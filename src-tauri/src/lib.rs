pub mod decode;
pub mod device;
pub mod engine;
pub mod infer;
pub mod library;
pub mod model;
pub mod separate;
pub mod wav;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use device::Verdict;
use engine::{Demucs, Device};
use library::Library;
use separate::{CANCELLED, STEMS, STEM_GAIN};

struct Core {
    library: Library,
    models: PathBuf,
    verdict: PathBuf,
    runtime: Option<PathBuf>,
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// One song is split at a time; two would only slow each other down.
    busy: Mutex<()>,
    small: infer::Pool,
}
type Shared<'a> = State<'a, Arc<Core>>;
type Res<T> = Result<T, String>;

/// File and model work runs off the main thread, so the window stays responsive.
async fn background<T: Send + 'static>(core: &Shared<'_>, f: impl FnOnce(&Core) -> Res<T> + Send + 'static) -> Res<T> {
    let core = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || f(&core)).await.map_err(|e| format!("A background task stopped: {e}"))?
}
fn header(r: &Request<'_>, name: &str) -> Res<String> {
    let v = r.headers().get(name).and_then(|v| v.to_str().ok()).ok_or_else(|| format!("missing {name}"))?;
    percent_encoding::percent_decode_str(v).decode_utf8().map(|s| s.into_owned()).map_err(|e| e.to_string())
}
fn body(r: &Request<'_>) -> Res<Vec<u8>> {
    match r.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        // Used when the system's web view can't send bytes directly.
        InvokeBody::Json(v) => serde_json::from_value(v.clone()).map_err(|_| "expected bytes".into()),
    }
}

#[tauri::command]
async fn library_list(core: Shared<'_>) -> Res<Vec<serde_json::Value>> {
    background(&core, |c| c.library.list()).await
}
#[tauri::command]
async fn library_load(core: Shared<'_>, id: String) -> Res<Option<String>> {
    background(&core, move |c| c.library.load(&id)).await
}
#[tauri::command]
async fn library_save(core: Shared<'_>, json: String) -> Res<()> {
    background(&core, move |c| c.library.save(&json)).await
}
#[tauri::command]
async fn library_delete(core: Shared<'_>, id: String) -> Res<()> {
    background(&core, move |c| c.library.delete(&id)).await
}
#[derive(Serialize)]
struct Usage {
    folder: String,
    bytes: u64,
}
#[tauri::command]
async fn library_usage(core: Shared<'_>) -> Res<Usage> {
    background(&core, |c| Ok(Usage { folder: c.library.root.display().to_string(), bytes: c.library.usage() })).await
}
/// Shows a song's folder, or the whole library, in the file manager.
#[tauri::command]
async fn library_reveal(app: AppHandle, core: Shared<'_>, id: Option<String>) -> Res<()> {
    let folder = match id {
        Some(id) => core.library.folder(&id)?.ok_or("This song's folder is missing.")?,
        None => core.library.root.clone(),
    };
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    app.opener().open_path(folder.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}
#[tauri::command]
async fn audio_save(core: Shared<'_>, request: Request<'_>) -> Res<()> {
    let (id, track) = (header(&request, "x-song")?, header(&request, "x-track")?);
    let gain: f32 = header(&request, "x-gain")?.parse().map_err(|_| "bad gain")?;
    let bytes = body(&request)?;
    background(&core, move |c| c.library.save_track(&id, &track, gain, &bytes)).await
}
#[tauri::command]
async fn audio_tracks(core: Shared<'_>, id: String) -> Res<Vec<(String, f64)>> {
    background(&core, move |c| c.library.tracks(&id)).await
}
#[tauri::command]
async fn audio_load(core: Shared<'_>, id: String, track: String) -> Res<Response> {
    background(&core, move |c| c.library.load_track(&id, &track).map(Response::new)).await
}

/// The rate, the number of channels and then each channel's samples.
#[tauri::command]
async fn decode_audio(request: Request<'_>) -> Res<Response> {
    let bytes = body(&request)?.to_vec();
    let d = tauri::async_runtime::spawn_blocking(move || decode::decode(bytes)).await.map_err(|e| e.to_string())??;
    let mut out = Vec::with_capacity(8 + d.channels.len() * d.channels[0].len() * 4);
    out.extend(d.rate.to_le_bytes());
    out.extend((d.channels.len() as u32).to_le_bytes());
    d.channels.iter().flatten().for_each(|v| out.extend(v.to_le_bytes()));
    Ok(Response::new(out))
}

/// Asks where to put an exported file. False means the person cancelled.
#[tauri::command]
async fn save_file(app: AppHandle, request: Request<'_>) -> Res<bool> {
    let name = header(&request, "x-name")?;
    let bytes = body(&request)?;
    let write = |p: PathBuf| std::fs::write(p, &bytes).map(|_| true).map_err(|e| format!("The file could not be saved: {e}"));
    // Automated tests can't operate the system's file dialog.
    if let Some(d) = std::env::var_os("DORELLO_EXPORTS") {
        return write(PathBuf::from(d).join(library::safe_name(&name)));
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app.dialog().file().set_file_name(&name);
    if let Some(ext) = std::path::Path::new(&name).extension().and_then(|e| e.to_str()) {
        dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
    }
    dialog.save_file(move |p| {
        let _ = tx.send(p);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten()).await.map_err(|e| e.to_string())?;
    match picked {
        Some(p) => write(p.into_path().map_err(|e| e.to_string())?),
        None => Ok(false),
    }
}

#[derive(Serialize)]
struct Computer {
    cores: usize,
    #[serde(rename = "memoryGB")]
    memory_gb: f64,
    verdict: Verdict,
    model: bool,
}
#[tauri::command]
async fn computer(core: Shared<'_>) -> Res<Computer> {
    background(&core, |c| {
        let memory = sysinfo::System::new_with_specifics(sysinfo::RefreshKind::nothing().with_memory(sysinfo::MemoryRefreshKind::everything())).map_or(0, |s| s.total_memory());
        Ok(Computer { cores: engine::threads(), memory_gb: memory as f64 / 1e9, verdict: Verdict::load(&c.verdict), model: model::present(&c.models) })
    })
    .await
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Step {
    Download { loaded: u64, total: u64 },
    Preparing,
    Progress { fraction: f32 },
    Note { message: String },
}
#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Choice {
    Auto,
    Processor,
    Graphics,
}
#[derive(Serialize)]
struct Split {
    device: Device,
    /// Seconds spent separating, without the download and the comparison.
    seconds: f32,
}

impl Core {
    fn start(&self, job: &str) -> Arc<AtomicBool> {
        self.jobs.lock().unwrap_or_else(|e| e.into_inner()).entry(job.into()).or_default().clone()
    }
    fn end(&self, job: &str) {
        self.jobs.lock().unwrap_or_else(|e| e.into_inner()).remove(job);
    }
    fn download(&self, stop: &AtomicBool, steps: &Channel<Step>) -> Res<PathBuf> {
        let mut shown = 0;
        model::fetch(&self.models, &mut |n| {
            if n - shown.min(n) > 1 << 20 || n == model::DEMUCS.bytes {
                shown = n;
                let _ = steps.send(Step::Download { loaded: n, total: model::DEMUCS.bytes });
            }
            !stop.load(Ordering::Relaxed)
        })
    }
    fn compare(&self, model: &std::path::Path, stop: &AtomicBool) -> Res<Verdict> {
        device::compare(model, &self.verdict, &|| !stop.load(Ordering::Relaxed))
    }

    fn split(&self, id: &str, choice: Choice, stop: &AtomicBool, steps: &Channel<Step>) -> Res<Split> {
        let go = || !stop.load(Ordering::Relaxed);
        let mix = self.library.track(id, "mix")?;
        let _turn = self.busy.lock().unwrap_or_else(|e| e.into_inner());
        if !go() {
            return Err(CANCELLED.into());
        }
        let model = self.download(stop, steps)?;
        let _ = steps.send(Step::Preparing);
        engine::init(self.runtime.as_deref())?;
        let mut device = match choice {
            Choice::Processor => Device::Processor,
            Choice::Graphics => Device::Graphics,
            Choice::Auto => {
                let mut v = Verdict::load(&self.verdict);
                if !v.known() {
                    v = self.compare(&model, stop)?;
                }
                v.best()
            }
        };
        let gain = self.library.gains(id)?.get("mix").and_then(|v| v.as_f64()).unwrap_or(1.0) as f32;
        let part = |s: &str| mix.with_file_name(format!("{s}.part"));
        let clean = || STEMS.iter().for_each(|s| drop(std::fs::remove_file(part(s))));
        let run = |device: Device| -> Res<f32> {
            let mut m = Demucs::load(&model, device)?;
            let t = std::time::Instant::now();
            separate::separate(&mix, part, gain, &mut m, |fraction| {
                let _ = steps.send(Step::Progress { fraction });
                go()
            })?;
            Ok(t.elapsed().as_secs_f32())
        };
        let mut result = run(device);
        if let (Device::Graphics, Err(e)) = (device, &result) {
            if e != CANCELLED {
                let why = device::short(e);
                let _ = steps.send(Step::Note { message: format!("The graphics card failed ({why}), so the processor was used instead.") });
                Verdict { problem: Some(why), ..Verdict::load(&self.verdict) }.save(&self.verdict);
                device = Device::Processor;
                result = run(device);
            }
        }
        let seconds = result.inspect_err(|_| clean())?;
        for s in STEMS {
            std::fs::rename(part(s), self.library.track(id, s)?).map_err(|e| format!("The separated audio could not be stored: {e}"))?;
        }
        self.library.set_gains(id, &STEMS, STEM_GAIN)?;
        Ok(Split { device, seconds })
    }
}

/// Splits a saved song. The parts are written to its folder.
#[tauri::command]
async fn split(core: Shared<'_>, job: String, id: String, device: Choice, steps: Channel<Step>) -> Res<Split> {
    background(&core, move |c| {
        let stop = c.start(&job);
        let r = c.split(&id, device, &stop, &steps);
        c.end(&job);
        r
    })
    .await
}
#[tauri::command]
async fn model_download(core: Shared<'_>, job: String, steps: Channel<Step>) -> Res<()> {
    background(&core, move |c| {
        let stop = c.start(&job);
        let r = c.download(&stop, &steps).map(|_| ());
        c.end(&job);
        r
    })
    .await
}
#[tauri::command]
fn cancel(core: Shared<'_>, job: String) {
    if let Some(s) = core.jobs.lock().unwrap_or_else(|e| e.into_inner()).get(&job) {
        s.store(true, Ordering::Relaxed);
    }
}
#[tauri::command]
async fn model_remove(core: Shared<'_>) -> Res<()> {
    background(&core, |c| model::remove(&c.models)).await
}
/// Loads one of the models that ship with the app.
#[tauri::command]
async fn infer_open(app: AppHandle, core: Shared<'_>, model: String) -> Res<infer::Names> {
    if !["basic_pitch", "oaf_drums", "beat_this_small0", "yamnet"].contains(&model.as_str()) {
        return Err("There is no such model.".into());
    }
    background(&core, move |c| {
        engine::init(c.runtime.as_deref())?;
        c.small.open(&model, || app.asset_resolver().get(format!("models/{model}.onnx")).map(|a| a.bytes).ok_or_else(|| "A model is missing from the app.".into()))
    })
    .await
}
#[tauri::command]
async fn infer_run(core: Shared<'_>, request: Request<'_>) -> Res<Response> {
    let model = header(&request, "x-model")?;
    let shapes: Vec<infer::Shape> = serde_json::from_str(&header(&request, "x-shapes")?).map_err(|e| e.to_string())?;
    let bytes = body(&request)?;
    background(&core, move |c| c.small.run(&model, &shapes, &bytes).map(Response::new)).await
}
#[tauri::command]
fn infer_close(core: Shared<'_>, model: String) {
    core.small.close(&model);
}
/// Times the processor against the graphics card.
#[tauri::command]
async fn compare_devices(core: Shared<'_>, job: String, steps: Channel<Step>) -> Res<Verdict> {
    background(&core, move |c| {
        let stop = c.start(&job);
        let r = (|| {
            let _turn = c.busy.lock().unwrap_or_else(|e| e.into_inner());
            let model = c.download(&stop, &steps)?;
            let _ = steps.send(Step::Preparing);
            engine::init(c.runtime.as_deref())?;
            c.compare(&model, &stop)
        })();
        c.end(&job);
        r
    })
    .await
}

/// The built app checks itself on every system: with `DORELLO_SELFTEST` set to a folder of songs it analyses
/// them, writes a report to `DORELLO_SELFTEST_REPORT` and quits.
#[tauri::command]
fn selftest() -> Option<Vec<String>> {
    let d = std::fs::read_dir(std::env::var_os("DORELLO_SELFTEST")?).ok()?;
    let mut f: Vec<String> = d.flatten().filter(|e| e.path().is_file()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    f.sort();
    Some(f)
}
#[tauri::command]
async fn selftest_file(name: String) -> Res<Response> {
    let d = std::env::var_os("DORELLO_SELFTEST").ok_or("not testing")?;
    let name = PathBuf::from(name).file_name().map(PathBuf::from).ok_or("bad name")?;
    std::fs::read(PathBuf::from(d).join(name)).map(Response::new).map_err(|e| e.to_string())
}
#[tauri::command]
fn selftest_done(app: AppHandle, report: String, ok: bool) -> Res<()> {
    let p = std::env::var_os("DORELLO_SELFTEST_REPORT").ok_or("not testing")?;
    std::fs::write(p, report).map_err(|e| e.to_string())?;
    app.exit(if ok { 0 } else { 1 });
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let p = app.path();
            let root = match std::env::var_os("DORELLO_LIBRARY") {
                Some(d) => d.into(),
                None => p.audio_dir().or_else(|_| p.home_dir())?.join("Dorello"),
            };
            let verdict = p.app_local_data_dir()?.join("speed.json");
            Verdict::recover(&verdict);
            app.manage(Arc::new(Core {
                library: Library { root },
                models: std::env::var_os("DORELLO_MODELS").map(PathBuf::from).unwrap_or(p.app_local_data_dir()?.join("models")),
                verdict,
                runtime: p.resource_dir().ok().map(|d| d.join("runtime")),
                jobs: Default::default(),
                busy: Default::default(),
                small: Default::default(),
            }));
            let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?;
            // Lets the click-through test attach on Windows, where the usual variable is ignored for administrators.
            #[cfg(windows)]
            let window = match std::env::var("DORELLO_DEBUG_PORT").ok().and_then(|p| p.parse::<u16>().ok()) {
                Some(port) => window.additional_browser_args(&format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}")),
                None => window,
            };
            window.build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            library_list, library_load, library_save, library_delete, library_usage, library_reveal, audio_save, audio_tracks, audio_load, decode_audio, save_file, computer, split, cancel, model_download, model_remove,
            compare_devices, infer_open, infer_run, infer_close, selftest, selftest_file, selftest_done
        ])
        .run(tauri::generate_context!())
        .expect("Dorello could not start");
}

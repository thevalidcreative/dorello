//! ONNX Runtime, loaded from the library that ships with the app.
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use ort::environment::Environment;
use ort::ep::{CPU, WebGPU};
use ort::session::{
    builder::{AutoDevicePolicy, GraphOptimizationLevel, SessionBuilder},
    RunOptions, Session,
};
use ort::value::TensorRef;

use crate::separate::{adds_up, Model, SEGMENT, STEMS};

static ENV: OnceLock<Environment> = OnceLock::new();
static INIT: Mutex<()> = Mutex::new(());

const LIBRARY: &str = if cfg!(windows) {
    "onnxruntime.dll"
} else if cfg!(target_os = "macos") {
    "libonnxruntime.dylib"
} else {
    "libonnxruntime.so"
};

/// `DORELLO_RUNTIME` points tests at a runtime folder; the app passes its resource folder.
pub fn init(folder: Option<&Path>) -> Result<(), String> {
    let _guard = INIT.lock().unwrap_or_else(|e| e.into_inner());
    if ENV.get().is_some() {
        return Ok(());
    }
    let folder = std::env::var_os("DORELLO_RUNTIME")
        .map(PathBuf::from)
        .or_else(|| folder.map(Path::to_path_buf))
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("runtime"));
    let env = ort::init_from(folder.join(LIBRARY))
        .map_err(|e| format!("The audio engine could not be loaded: {e}"))?
        .build()
        .map_err(|e| format!("The audio engine could not start: {e}"))?;
    let _ = ENV.set(env);
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    Processor,
    Graphics,
}

/// Physical cores: hyper-threads slow this kind of work down.
pub fn threads() -> usize {
    sysinfo::System::physical_core_count().unwrap_or_else(|_| std::thread::available_parallelism().map_or(4, |n| n.get())).clamp(1, 16)
}

/// `ort` adds Apple's CoreML to every session unless told not to, and CoreML cannot compile the separation model.
fn builder() -> Result<SessionBuilder, String> {
    let env = ENV.get().ok_or("The audio engine is not loaded.")?;
    Session::builder(env).map_err(|e| e.to_string())?.with_auto_device(AutoDevicePolicy::PreferCPU).map_err(|e| e.to_string())
}

/// A session for one of the small models.
pub fn small(bytes: &[u8]) -> Result<Session, String> {
    let b = |e: ort::Error<SessionBuilder>| e.to_string();
    builder()?.with_intra_threads(threads()).map_err(b)?.commit_from_memory(bytes).map_err(|e| e.to_string())
}

pub struct Demucs {
    session: Session,
    device: Device,
    checked: u8,
    /// Seconds the last segment took.
    pub last: f32,
    /// Stops a segment that takes longer than this.
    pub limit: Option<Duration>,
}

pub const TOO_SLOW: &str = "it is slower than the processor";

impl Demucs {
    pub fn load(model: &Path, device: Device) -> Result<Self, String> {
        let e = |e: ort::Error| e.to_string();
        let b = |e: ort::Error<SessionBuilder>| e.to_string();
        let mut builder = builder()?
            .with_optimization_level(GraphOptimizationLevel::Level1)
            .map_err(b)?
            // Folding Demucs' large constants takes several gigabytes, so they are computed per run.
            .with_config_entry("optimization.constant_folding_max_output_size_in_bytes", "1000000")
            .map_err(b)?
            .with_intra_threads(threads())
            .map_err(b)?;
        builder = match device {
            Device::Graphics => builder.with_execution_providers([WebGPU::default().build().error_on_failure()]).map_err(b)?,
            // Without reusing buffers between steps this needs 2.4 GB instead of 4.6 GB, at the same speed.
            Device::Processor => builder
                .with_memory_pattern(false)
                .map_err(b)?
                .with_execution_providers([CPU::default().with_arena_allocator(false).build()])
                .map_err(b)?,
        };
        let session = builder.commit_from_file(model).map_err(e)?;
        Ok(Self { session, device, checked: 0, last: 0.0, limit: None })
    }
}

impl Model for Demucs {
    fn run(&mut self, input: &[f32]) -> Result<Vec<f32>, String> {
        let t = Instant::now();
        let out = {
            let x = TensorRef::from_array_view(([1usize, 2, SEGMENT], input)).map_err(|e| e.to_string())?;
            let options = Arc::new(RunOptions::new().map_err(|e| e.to_string())?);
            let (done, finished) = mpsc::channel::<()>();
            let watch = self.limit.map(|limit| {
                let options = options.clone();
                std::thread::spawn(move || {
                    let late = finished.recv_timeout(limit) == Err(mpsc::RecvTimeoutError::Timeout);
                    late && options.terminate().is_ok()
                })
            });
            let y = self.session.run_with_options(ort::inputs![x], &*options);
            drop(done);
            if watch.is_some_and(|w| w.join().unwrap_or(false)) {
                return Err(TOO_SLOW.into());
            }
            let y = y.map_err(|e| e.to_string())?;
            let (_, data) = y[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            if data.len() != STEMS.len() * 2 * SEGMENT {
                return Err("The separation model returned an unexpected result.".into());
            }
            data.to_vec()
        };
        if self.device == Device::Graphics && self.checked < 2 {
            match adds_up(input, &out) {
                Some(true) => self.checked += 1,
                Some(false) => return Err("the graphics driver returned wrong results".into()),
                None => {}
            }
        }
        self.last = t.elapsed().as_secs_f32();
        Ok(out)
    }
}

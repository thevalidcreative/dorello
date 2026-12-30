use std::fs;
use std::path::Path;

use dorello_lib::device::Verdict;
use dorello_lib::engine::Device;
use dorello_lib::library::{safe_name, Library};
use dorello_lib::separate::{adds_up, separate, Model, CANCELLED, SEGMENT, STEMS, STRIDE};
use dorello_lib::wav::{WavReader, WavWriter};

/// Stands in for Demucs: gives each stem a fixed share of the input, so the parts add up to the song.
struct Shares {
    share: [f32; 6],
    runs: usize,
}
impl Model for Shares {
    fn run(&mut self, x: &[f32]) -> Result<Vec<f32>, String> {
        self.runs += 1;
        Ok(self.share.iter().flat_map(|k| x.iter().map(move |v| v * k)).collect())
    }
}
fn song(path: &Path, frames: usize) -> Vec<i16> {
    let x: Vec<i16> = (0..frames).flat_map(|i| [((i as f32 * 0.031).sin() * 9000.0) as i16 + 40, ((i as f32 * 0.017).cos() * 7000.0) as i16]).collect();
    let mut w = WavWriter::create(path).unwrap();
    w.write(&x).unwrap();
    w.finish().unwrap();
    x
}
fn read(path: &Path) -> Vec<i16> {
    let mut r = WavReader::open(path).unwrap();
    r.read(r.frames as usize).unwrap()
}

#[test]
fn splitting_keeps_length_and_level_at_every_song_length() {
    for frames in [1, 5000, SEGMENT, SEGMENT + 1, STRIDE * 2 + 77, STRIDE * 3 + 200_000] {
        let d = tempfile::tempdir().unwrap();
        let mix = d.path().join("mix.wav");
        let x = song(&mix, frames);
        let mut m = Shares { share: [0.5, 0.1, 0.1, 0.1, 0.1, 0.1], runs: 0 };
        let mut seen = vec![];
        separate(&mix, |s| d.path().join(format!("{s}.wav")), 1.0, &mut m, |f| {
            seen.push(f);
            true
        })
        .unwrap();
        assert_eq!(m.runs, frames.saturating_sub(SEGMENT / 4).div_ceil(STRIDE).max(1));
        assert!(seen.windows(2).all(|w| w[0] <= w[1]) && *seen.last().unwrap() == 1.0);
        let parts: Vec<Vec<i16>> = STEMS.iter().map(|s| read(&d.path().join(format!("{s}.wav")))).collect();
        assert!(parts.iter().all(|p| p.len() == x.len()));
        // Added back together with their gain, the parts are the song, across every seam.
        let worst = (0..x.len()).map(|i| (parts.iter().map(|p| p[i] as i32).sum::<i32>() * 2 - x[i] as i32).abs()).max().unwrap();
        assert!(worst <= 8, "{frames} frames: off by {worst}");
    }
}

#[test]
fn splitting_can_be_cancelled() {
    let d = tempfile::tempdir().unwrap();
    let mix = d.path().join("mix.wav");
    song(&mix, STRIDE * 4);
    let mut m = Shares { share: [0.2; 6], runs: 0 };
    let r = separate(&mix, |s| d.path().join(s), 1.0, &mut m, |f| f < 0.4);
    assert_eq!(r.unwrap_err(), CANCELLED);
    assert!(m.runs < 4);
}

#[test]
fn wrong_graphics_results_are_noticed() {
    let x: Vec<f32> = (0..7000).map(|i| (i as f32 * 0.1).sin()).collect();
    let good: Vec<f32> = (0..6).flat_map(|_| x.iter().map(|v| v / 6.0)).collect();
    assert_eq!(adds_up(&x, &good), Some(true));
    assert_eq!(adds_up(&x, &vec![0.0; x.len() * 6]), Some(false));
    assert_eq!(adds_up(&x, &vec![f32::NAN; x.len() * 6]), Some(false));
    assert_eq!(adds_up(&vec![0.0; 7000], &vec![0.0; 42000]), None);
}

#[test]
fn songs_are_real_files_that_survive() {
    let d = tempfile::tempdir().unwrap();
    let lib = Library { root: d.path().join("Dorello") };
    assert!(lib.list().unwrap().is_empty());
    assert!(lib.load("abc").unwrap().is_none());
    let json = |name: &str, at: i64| format!(r#"{{"id":"abc","name":"{name}","updatedAt":{at},"analysis":{{"key":1,"notes":[1,2],"drums":[3]}}}}"#);
    lib.save(&json("AC/DC: Live?", 1)).unwrap();
    lib.save(&json("Renamed", 2)).unwrap();
    assert_eq!(lib.load("abc").unwrap().unwrap(), json("Renamed", 2));
    let folder = lib.folder("abc").unwrap().unwrap();
    assert_eq!(folder.file_name().unwrap(), "AC DC Live [abc]");
    // People may rename the folder, as long as the id stays.
    fs::rename(&folder, lib.root.join("My song [abc]")).unwrap();
    let list = lib.list().unwrap();
    assert_eq!((list.len(), list[0]["name"].as_str(), list[0]["analysis"]["notes"].as_array().unwrap().len()), (1, Some("Renamed"), 0));

    let planar: Vec<u8> = (0..600_000i32).flat_map(|i| ((i % 30_000) as i16 - 15_000).to_le_bytes()).collect();
    lib.save_track("abc", "mix", 1.0, &planar).unwrap();
    lib.save_track("abc", "drums", 2.0, &planar).unwrap();
    assert_eq!(lib.load_track("abc", "mix").unwrap(), planar);
    assert_eq!(lib.tracks("abc").unwrap(), [("mix".to_string(), 1.0), ("drums".to_string(), 2.0)]);
    assert!(lib.usage() > 2_400_000);
    // Any audio program can open the parts.
    assert_eq!(&fs::read(lib.track("abc", "drums").unwrap()).unwrap()[..4], b"RIFF");
    assert!(!fs::read_dir(lib.folder("abc").unwrap().unwrap()).unwrap().flatten().any(|f| f.path().extension().is_some_and(|e| e == "tmp")));
}

#[test]
fn paths_cannot_leave_the_library() {
    let d = tempfile::tempdir().unwrap();
    let lib = Library { root: d.path().join("Dorello") };
    for id in ["", "../x", "a/b", "a\\b", "a]b", ".", "ü"] {
        assert!(lib.load(id).is_err(), "{id}");
        assert!(lib.save(&serde_json::json!({ "id": id, "name": "x" }).to_string()).is_err());
        assert!(lib.delete(id).is_err());
    }
    lib.save(r#"{"id":"ok","name":"../../evil"}"#).unwrap();
    assert!(lib.folder("ok").unwrap().unwrap().starts_with(&lib.root));
    assert!(lib.track("ok", "../song").is_err() && lib.track("ok", "song").is_err());
    assert_eq!(safe_name("..."), "Song");
    assert!(!d.path().join("evil [ok]").exists());
}

#[test]
fn a_damaged_song_does_not_hide_the_others() {
    let d = tempfile::tempdir().unwrap();
    let lib = Library { root: d.path().to_path_buf() };
    lib.save(r#"{"id":"good","name":"Good"}"#).unwrap();
    fs::create_dir(d.path().join("Bad [bad]")).unwrap();
    fs::write(d.path().join("Bad [bad]/song.json"), "{ nope").unwrap();
    fs::write(d.path().join("notes.txt"), "mine").unwrap();
    assert_eq!(lib.list().unwrap().len(), 1);
}

#[test]
fn foreign_wav_files_are_refused_not_misread() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("x.wav");
    fs::write(&p, b"RIFF").unwrap();
    assert!(WavReader::open(&p).is_err());
    song(&p, 100);
    let mut b = fs::read(&p).unwrap();
    b[22] = 1; // mono
    fs::write(&p, &b).unwrap();
    assert!(WavReader::open(&p).is_err());
    // A file cut short plays up to where it ends.
    song(&p, 100);
    let b = fs::read(&p).unwrap();
    fs::write(&p, &b[..44 + 40]).unwrap();
    assert_eq!(WavReader::open(&p).unwrap().frames, 10);
}

#[test]
fn the_faster_device_wins_and_a_crash_is_remembered() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("speed.json");
    let v = |p, g| Verdict { processor: Some(p), graphics: Some(g), ..Default::default() };
    assert_eq!(v(3.0, 1.0).best(), Device::Graphics);
    assert_eq!(v(1.0, 3.0).best(), Device::Processor);
    assert_eq!(Verdict::default().best(), Device::Processor);
    assert!(!Verdict::load(&f).known());
    Verdict { trying: true, ..v(3.0, 1.0) }.save(&f);
    Verdict::recover(&f);
    assert!(Verdict::load(&f).known() && Verdict::load(&f).best() == Device::Processor);
}

/// The page and the native side must read each other's bytes the same way, so this uses a real model.
#[test]
fn small_models_run_on_raw_bytes() {
    use dorello_lib::infer::{Pool, Shape};
    if dorello_lib::engine::init(None).is_err() {
        panic!("run `node scripts/native-runtime.mjs` first");
    }
    let p = Pool::default();
    p.open("pitch", || Ok(fs::read("../public/models/basic_pitch.onnx").unwrap())).unwrap();
    let names = serde_json::to_value(p.open("pitch", || panic!("loaded twice")).unwrap()).unwrap();
    let shape = [Shape { name: names["inputs"][0].as_str().unwrap().into(), dims: vec![1, 43_844, 1] }];
    let x: Vec<u8> = (0..43_844).flat_map(|i| ((i as f32 * 0.125_4).sin() * 0.5).to_le_bytes()).collect(); // 440 Hz
    let y = p.run("pitch", &shape, &x).unwrap();
    let n = u32::from_le_bytes(y[..4].try_into().unwrap()) as usize;
    let meta: Vec<Shape> = serde_json::from_slice(&y[4..4 + n]).unwrap();
    assert_eq!(meta.len(), names["outputs"].as_array().unwrap().len());
    assert_eq!(y.len(), 4 + n + meta.iter().map(|m| m.dims.iter().product::<usize>() * 4).sum::<usize>());
    assert!(p.run("pitch", &shape, &x[..400]).is_err());
    p.close("pitch");
    assert!(p.run("pitch", &shape, &x).is_err());
}

#[test]
fn decodes_every_format_but_opus_without_the_system() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../e2e/audio");
    let mut seen = 0;
    for f in fs::read_dir(folder).unwrap().flatten().map(|f| f.path()) {
        if f.extension().is_some_and(|e| e == "opus") {
            continue;
        }
        let d = dorello_lib::decode::decode(fs::read(&f).unwrap()).unwrap_or_else(|e| panic!("{f:?}: {e}"));
        let seconds = d.channels[0].len() as f32 / d.rate as f32;
        let peak = d.channels.iter().flatten().fold(0f32, |a, v| a.max(v.abs()));
        assert!(d.channels.len() == 2 && d.channels[0].len() == d.channels[1].len(), "{f:?}");
        assert!((seconds - 2.5).abs() < 0.15 && peak > 0.05 && peak < 1.2, "{f:?}: {seconds} s, peak {peak}");
        seen += 1;
    }
    assert!(seen >= 10);
    assert!(dorello_lib::decode::decode(b"this is not audio".to_vec()).is_err());
}

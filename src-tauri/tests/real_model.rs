//! Runs the real model. Needs the runtime and `DORELLO_MODELS`; the download itself is part of the test.
//! cargo test --release --test real_model -- --ignored --nocapture
use std::path::{Path, PathBuf};
use std::time::Instant;

use dorello_lib::{device, engine, model, separate, wav};

fn setup() -> PathBuf {
    engine::init(None).unwrap();
    let folder = PathBuf::from(std::env::var_os("DORELLO_MODELS").expect("DORELLO_MODELS"));
    model::fetch(&folder, &mut |_| true).unwrap()
}

/// Four seconds of bass, then four of noise bursts, repeated.
fn song(path: &Path, seconds: usize) {
    let mut w = wav::WavWriter::create(path).unwrap();
    let mut seed = 7u32;
    for s in 0..seconds {
        let block: Vec<i16> = (0..44_100usize)
            .flat_map(|i| {
                let t = i as f32 / 44_100.0;
                let v = if s % 8 < 4 {
                    (1..5).map(|h| (t * 55.0 * h as f32 * std::f32::consts::TAU).sin() / h as f32).sum::<f32>() * 6000.0
                } else {
                    seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    (seed as f32 / u32::MAX as f32 - 0.5) * 20_000.0 * (-(t * 4.0).fract() * 12.0).exp()
                } as i16;
                [v, v]
            })
            .collect();
        w.write(&block).unwrap();
    }
    w.finish().unwrap();
}
fn energy(p: &Path, from: usize, to: usize) -> f64 {
    let mut r = wav::WavReader::open(p).unwrap();
    let x = r.read(r.frames as usize).unwrap();
    x[from * 88_200..to * 88_200].iter().map(|v| (*v as f64).powi(2)).sum()
}

#[test]
#[ignore]
fn splits_drums_from_bass() {
    let m = setup();
    let d = tempfile::tempdir().unwrap();
    let mix = d.path().join("mix.wav");
    song(&mix, 24);
    let mut demucs = engine::Demucs::load(&m, engine::Device::Processor).unwrap();
    let t = Instant::now();
    let out = |s: &str| d.path().join(format!("{s}.wav"));
    separate::separate(&mix, out, 1.0, &mut demucs, |_| true).unwrap();
    println!("processor: 24 s of audio in {:.1} s with {} threads", t.elapsed().as_secs_f32(), engine::threads());
    assert!(energy(&out("bass"), 1, 3) > 10.0 * energy(&out("drums"), 1, 3), "bass");
    assert!(energy(&out("drums"), 13, 15) > 10.0 * energy(&out("bass"), 13, 15), "drums");
}

/// A computer without a usable graphics card must end up on the processor, not fail.
#[test]
#[ignore]
fn compares_devices() {
    let m = setup();
    let d = tempfile::tempdir().unwrap();
    let v = device::compare(&m, &d.path().join("speed.json"), &|| true).unwrap();
    println!("comparison: {v:?}, best: {:?}", v.best());
    assert!(v.known() && !v.trying);
    // The check used on graphics results must accept the processor's.
    let x: Vec<f32> = (0..2 * separate::SEGMENT).map(|i| ((i * i % 7919) as f32 / 7919.0 - 0.5) * 2.0).collect();
    let y = separate::Model::run(&mut engine::Demucs::load(&m, engine::Device::Processor).unwrap(), &x).unwrap();
    assert_eq!(separate::adds_up(&x, &y), Some(true));
}

/// An emulated graphics card can need minutes for one segment, so a run must stop at its limit.
#[test]
#[ignore]
fn stops_at_the_time_limit() {
    let m = setup();
    let mut demucs = engine::Demucs::load(&m, engine::Device::Processor).unwrap();
    let x = vec![0.1f32; 2 * separate::SEGMENT];
    demucs.limit = Some(std::time::Duration::from_millis(100));
    let t = Instant::now();
    assert_eq!(separate::Model::run(&mut demucs, &x).unwrap_err(), engine::TOO_SLOW);
    println!("stopped after {:.1} s", t.elapsed().as_secs_f32());
    demucs.limit = None;
    assert!(separate::Model::run(&mut demucs, &x).is_ok());
}

/// Runs where there is a real graphics card. Elsewhere it says why it did not.
#[test]
#[ignore]
fn splits_on_the_graphics_card() {
    if !device::has_card() {
        return println!("graphics: not tested here, there is no graphics card");
    }
    let m = setup();
    let d = tempfile::tempdir().unwrap();
    let mix = d.path().join("mix.wav");
    song(&mix, 24);
    let out = |s: &str| d.path().join(format!("{s}.wav"));
    let t = Instant::now();
    let r = engine::Demucs::load(&m, engine::Device::Graphics).and_then(|mut demucs| {
        demucs.limit = Some(std::time::Duration::from_secs(60));
        separate::separate(&mix, out, 1.0, &mut demucs, |_| true)
    });
    match r {
        Err(e) if e == engine::TOO_SLOW || e.contains("adapter") => return println!("graphics: not tested here, {}", device::short(&e)),
        r => r.unwrap(),
    }
    println!("graphics: 24 s of audio in {:.1} s", t.elapsed().as_secs_f32());
    assert!(energy(&out("bass"), 1, 3) > 10.0 * energy(&out("drums"), 1, 3), "bass");
    assert!(energy(&out("drums"), 13, 15) > 10.0 * energy(&out("bass"), 13, 15), "drums");
}

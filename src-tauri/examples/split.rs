//! Splits a WAV file and prints the speed: cargo run --release --example split -- model.onnx mix.wav out [gpu]
use dorello_lib::{engine, separate, wav};
use std::{path::Path, time::Instant};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    engine::init(None).unwrap();
    let device = if a.get(4).is_some_and(|x| x == "gpu") { engine::Device::Graphics } else { engine::Device::Processor };
    let seconds = wav::WavReader::open(Path::new(&a[2])).unwrap().frames as f32 / wav::RATE as f32;
    let t = Instant::now();
    let mut m = engine::Demucs::load(Path::new(&a[1]), device).unwrap();
    let loaded = t.elapsed().as_secs_f32();
    let t = Instant::now();
    std::fs::create_dir_all(&a[3]).unwrap();
    separate::separate(Path::new(&a[2]), |s| Path::new(&a[3]).join(format!("{s}.wav")), 1.0, &mut m, |_| true).unwrap();
    let took = t.elapsed().as_secs_f32();
    println!("{device:?}: loaded in {loaded:.1} s, {seconds:.0} s of audio in {took:.1} s, {:.2} times real time, last segment {:.1} s", seconds / took, m.last);
}

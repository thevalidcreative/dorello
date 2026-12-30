//! Chunked HT-Demucs separation from disk to disk. It mirrors src/engine/separation/demucs.ts, but only one
//! segment is in memory at a time, so a two-hour recording needs no more than a short one.
use std::path::Path;

use crate::wav::{WavReader, WavWriter};

pub const SEGMENT: usize = 343_980;
pub const OVERLAP: usize = SEGMENT / 4;
pub const STRIDE: usize = SEGMENT - OVERLAP;
/// In the order the model returns them.
pub const STEMS: [&str; 6] = ["drums", "bass", "other", "vocals", "guitar", "piano"];
/// Stems can overshoot the mix slightly, so they are stored with 6 dB of headroom.
pub const STEM_GAIN: f32 = 2.0;
pub const CANCELLED: &str = "cancelled";

pub trait Model {
    /// Takes one planar stereo segment, returns the stems as [stem][channel][sample], flattened.
    fn run(&mut self, input: &[f32]) -> Result<Vec<f32>, String>;
}

fn quantise(v: f32) -> i16 {
    // Halves round up like Math.round, so both versions of the app give the same samples.
    (v * (32767.0 / STEM_GAIN) + 0.5).floor().clamp(-32768.0, 32767.0) as i16
}

/// `out(stem)` gives each stem's path. `progress` gets 0 to 1 and returns false to stop.
pub fn separate(
    mix: &Path,
    out: impl Fn(&str) -> std::path::PathBuf,
    gain: f32,
    model: &mut dyn Model,
    mut progress: impl FnMut(f32) -> bool,
) -> Result<(), String> {
    let io = |e: std::io::Error| format!("The audio files could not be read or written: {e}");
    let mut wav = WavReader::open(mix).map_err(io)?;
    let n = wav.frames as usize;
    if n == 0 {
        return Err("This recording is empty.".into());
    }
    let k = gain as f64 / 32767.0;

    // Same normalisation as the reference implementation: zero mean, unit deviation of the mono mix.
    let (mut sum, mut squares) = (0f64, 0f64);
    loop {
        let x = wav.read(1 << 18).map_err(io)?;
        if x.is_empty() {
            break;
        }
        for f in x.chunks_exact(2) {
            let v = (f[0] as f64 + f[1] as f64) * k / 2.0;
            sum += v;
            squares += v * v;
        }
    }
    let mean = sum / n as f64;
    let std = ((squares / n as f64 - mean * mean).max(0.0).sqrt() + 1e-8) as f32;
    let mean = mean as f32;
    wav.rewind().map_err(io)?;

    let mut writers = Vec::new();
    for s in STEMS {
        writers.push(WavWriter::create(&out(s)).map_err(io)?);
    }
    let chunks = n.saturating_sub(OVERLAP).div_ceil(STRIDE).max(1);
    let mut window: Vec<i16> = Vec::new();
    let mut tail = vec![0f32; STEMS.len() * 2 * OVERLAP];
    let mut input = vec![0f32; 2 * SEGMENT];
    for c in 0..chunks {
        if !progress(c as f32 / chunks as f32) {
            return Err(CANCELLED.into());
        }
        window.extend(wav.read(SEGMENT - window.len() / 2).map_err(io)?);
        let len = window.len() / 2;
        input.fill(0.0);
        for (i, f) in window.chunks_exact(2).enumerate() {
            input[i] = (f[0] as f32 * k as f32 - mean) / std;
            input[SEGMENT + i] = (f[1] as f32 * k as f32 - mean) / std;
        }
        let y = model.run(&input)?;
        if y.len() != STEMS.len() * 2 * SEGMENT {
            return Err("The separation model returned an unexpected result.".into());
        }
        let last = c == chunks - 1;
        let end = if last { len } else { STRIDE };
        for (s, w) in writers.iter_mut().enumerate() {
            let offset = if s == 0 { mean } else { 0.0 };
            let mut block = vec![0i16; end * 2];
            for ch in 0..2 {
                let (src, t) = ((s * 2 + ch) * SEGMENT, (s * 2 + ch) * OVERLAP);
                for i in 0..end {
                    let mut v = y[src + i];
                    if c > 0 && i < OVERLAP {
                        let a = (i as f32 + 0.5) / OVERLAP as f32;
                        v = v * a + tail[t + i] * (1.0 - a);
                    }
                    block[i * 2 + ch] = quantise(v * std + offset);
                }
                if !last {
                    tail[t..t + OVERLAP].copy_from_slice(&y[src + STRIDE..src + SEGMENT]);
                }
            }
            w.write(&block).map_err(io)?;
        }
        window.drain(..(STRIDE * 2).min(window.len()));
    }
    for w in writers {
        w.finish().map_err(io)?;
    }
    progress(1.0);
    Ok(())
}

/// Demucs stems add up to the input. Some graphics drivers return garbage without an error.
pub fn adds_up(input: &[f32], stems: &[f32]) -> Option<bool> {
    let (mut err, mut reference) = (0f64, 0f64);
    for i in (0..input.len()).step_by(7) {
        let s: f64 = (0..STEMS.len()).map(|k| stems[k * input.len() + i] as f64).sum();
        err += (s - input[i] as f64).powi(2);
        reference += (input[i] as f64).powi(2);
    }
    // Near-silence says nothing either way.
    (reference > 1.0).then_some(err < 0.25 * reference)
}

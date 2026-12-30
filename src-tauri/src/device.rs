//! Which of the processor and the graphics card splits songs faster on this computer. Measured once and remembered.
use std::fs;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::engine::{Demucs, Device};
use crate::separate::{Model, CANCELLED, SEGMENT};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Verdict {
    /// Seconds each needs for one 7.8-second segment.
    pub processor: Option<f32>,
    pub graphics: Option<f32>,
    /// Why the graphics card is not used, if it failed.
    pub problem: Option<String>,
    /// Set while the graphics card is being tried. Still being set at the next start means the driver crashed the app.
    pub trying: bool,
}

impl Verdict {
    pub fn load(file: &Path) -> Self {
        fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }
    /// Called once at start, before anything can be running.
    pub fn recover(file: &Path) {
        let mut v = Self::load(file);
        if v.trying {
            v.trying = false;
            v.graphics = None;
            v.problem = Some("the graphics driver stopped the app last time".into());
            v.save(file);
        }
    }
    pub fn save(&self, file: &Path) {
        if let Some(d) = file.parent() {
            let _ = fs::create_dir_all(d);
        }
        let _ = fs::write(file, serde_json::to_vec_pretty(self).unwrap_or_default());
    }
    pub fn known(&self) -> bool {
        self.problem.is_some() || (self.processor.is_some() && self.graphics.is_some())
    }
    pub fn best(&self) -> Device {
        match (self.processor, self.graphics) {
            (Some(p), Some(g)) if self.problem.is_none() && g < p => Device::Graphics,
            _ => Device::Processor,
        }
    }
}

const NO_CARD: &str = "no supported graphics card was found";

/// Computers without a card may offer an emulated one that needs minutes for a few seconds of music and cannot be
/// stopped half-way, so it must not even be tried.
#[cfg(windows)]
pub fn has_card() -> bool {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    const MICROSOFT: u32 = 0x1414;
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return true };
    (0..)
        .map_while(|i| unsafe { factory.EnumAdapters1(i) }.ok())
        .filter_map(|a| unsafe { a.GetDesc1() }.ok())
        .any(|d| d.VendorId != MICROSOFT && d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 == 0)
}
#[cfg(target_os = "linux")]
pub fn has_card() -> bool {
    fs::read_dir("/dev/dri").is_ok_and(|d| d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD")))
}
#[cfg(target_os = "macos")]
pub fn has_card() -> bool {
    true
}

/// Times both on the same noise. Noise is loud everywhere, so wrong graphics results are always noticed.
pub fn compare(model: &Path, file: &Path, keep_going: &dyn Fn() -> bool) -> Result<Verdict, String> {
    let mut seed = 1u32;
    let x: Vec<f32> = (0..2 * SEGMENT)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            seed as f32 / u32::MAX as f32 * 2.0 - 1.0
        })
        .collect();
    let time = |d: Device, limits: &[Option<Duration>]| -> Result<f32, String> {
        let mut m = Demucs::load(model, d)?;
        let mut best = f32::MAX;
        for limit in limits {
            if !keep_going() {
                return Err(CANCELLED.into());
            }
            m.limit = *limit;
            m.run(&x)?;
            best = best.min(m.last);
        }
        Ok(best)
    };
    let mut v = Verdict::default();
    // Twice, so that something else running for a moment does not decide it.
    let processor = time(Device::Processor, &[None, None])?;
    v.processor = Some(processor);
    if !has_card() {
        v.problem = Some(NO_CARD.into());
        v.save(file);
        return Ok(v);
    }
    v.trying = true;
    v.save(file);
    // The first run on a graphics card compiles its programs, so the second one counts. Neither run may go on
    // once it has clearly lost.
    let limits = [45.0 + 4.0 * processor, 1.5 * processor].map(|s| Some(Duration::from_secs_f32(s)));
    let graphics = time(Device::Graphics, &limits);
    v.trying = false;
    match graphics {
        Ok(s) => v.graphics = Some(s),
        Err(e) if e == CANCELLED => {
            let _ = fs::remove_file(file);
            return Err(e);
        }
        Err(e) => v.problem = Some(short(&e)),
    }
    v.save(file);
    Ok(v)
}

/// Runtime errors carry source paths and code; people need the last sentence.
pub fn short(e: &str) -> String {
    if e.contains("adapter") {
        return NO_CARD.into();
    }
    let line = e.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or(e).trim();
    line.chars().take(200).collect()
}

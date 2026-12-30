//! Which of the processor and the graphics card splits songs faster on this computer. Measured once and remembered.
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::engine::{Demucs, Device};
use crate::separate::{Model, SEGMENT};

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

/// Times both on the same noise. Noise is loud everywhere, so wrong graphics results are always noticed.
pub fn compare(model: &Path, file: &Path, keep_going: &dyn Fn() -> bool) -> Result<Verdict, String> {
    let mut seed = 1u32;
    let x: Vec<f32> = (0..2 * SEGMENT)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            seed as f32 / u32::MAX as f32 * 2.0 - 1.0
        })
        .collect();
    let time = |d: Device, runs: usize| -> Result<f32, String> {
        let mut m = Demucs::load(model, d)?;
        for _ in 0..runs {
            if !keep_going() {
                return Err(crate::separate::CANCELLED.into());
            }
            m.run(&x)?;
        }
        Ok(m.last)
    };
    let mut v = Verdict { trying: true, ..Default::default() };
    v.save(file);
    // The first run on a graphics card compiles its programs, so the second one counts.
    let graphics = time(Device::Graphics, 2);
    v.trying = false;
    match graphics {
        Ok(s) => v.graphics = Some(s),
        Err(e) if e == crate::separate::CANCELLED => {
            let _ = fs::remove_file(file);
            return Err(e);
        }
        Err(e) => v.problem = Some(short(&e)),
    }
    v.save(file);
    if v.graphics.is_some() {
        match time(Device::Processor, 1) {
            Ok(s) => v.processor = Some(s),
            Err(e) if e == crate::separate::CANCELLED => {
                let _ = fs::remove_file(file);
                return Err(e);
            }
            Err(e) => return Err(e),
        }
        v.save(file);
    }
    Ok(v)
}

/// Runtime errors carry source paths and code; people need the last sentence.
pub fn short(e: &str) -> String {
    if e.contains("adapter") {
        return "no supported graphics card was found".into();
    }
    let line = e.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or(e).trim();
    line.chars().take(200).collect()
}

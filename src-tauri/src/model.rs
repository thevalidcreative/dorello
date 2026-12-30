//! The separation model: downloaded once, checked, and kept in the app's data folder.
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

pub struct Spec {
    pub url: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

/// The same file as `demucsGpu` in src/engine/models/registry.ts. It runs on graphics cards and processors.
pub const DEMUCS: Spec = Spec {
    url: "https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/0c850a01007f48d94900b21b49a0d0ae1a17239f/htdemucs_6s.onnx",
    bytes: 284_797_240,
    sha256: "a3f5050696cda4b2344d465123acb21ee699dad7d0634dba1d282497a04ac86a",
};

pub fn path(folder: &Path) -> PathBuf {
    folder.join(format!("htdemucs-6s-{}.onnx", &DEMUCS.sha256[..12]))
}
pub fn present(folder: &Path) -> bool {
    fs::metadata(path(folder)).is_ok_and(|m| m.len() == DEMUCS.bytes)
}
pub fn remove(folder: &Path) -> Result<(), String> {
    match fs::remove_file(path(folder)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("The model could not be removed: {e}")),
        _ => Ok(()),
    }
}

/// `progress` gets the bytes so far and returns false to stop.
pub fn fetch(folder: &Path, progress: &mut dyn FnMut(u64) -> bool) -> Result<PathBuf, String> {
    let target = path(folder);
    if present(folder) {
        return Ok(target);
    }
    fs::create_dir_all(folder).map_err(|e| format!("The model folder can't be created: {e}"))?;
    let part = target.with_extension("part");
    let mut last = String::new();
    for attempt in 0..3u32 {
        match attempt_download(&part, progress) {
            Ok(()) => return fs::rename(&part, &target).map(|_| target).map_err(|e| format!("The model could not be stored: {e}")),
            Err(e) if e == crate::separate::CANCELLED => {
                let _ = fs::remove_file(&part);
                return Err(e);
            }
            Err(e) => last = e,
        }
        std::thread::sleep(std::time::Duration::from_millis(800 << attempt));
    }
    let _ = fs::remove_file(&part);
    Err(format!("Could not download the separation model: {last}. Check your connection and try again."))
}

fn attempt_download(part: &Path, progress: &mut dyn FnMut(u64) -> bool) -> Result<(), String> {
    let client = reqwest::blocking::Client::builder().timeout(None).connect_timeout(std::time::Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let mut res = client.get(DEMUCS.url).send().and_then(|r| r.error_for_status()).map_err(|e| e.without_url().to_string())?;
    let mut file = File::create(part).map_err(|e| e.to_string())?;
    let (mut hash, mut n, mut buf) = (Sha256::new(), 0u64, vec![0u8; 1 << 18]);
    loop {
        let k = res.read(&mut buf).map_err(|e| e.to_string())?;
        if k == 0 {
            break;
        }
        n += k as u64;
        if n > DEMUCS.bytes {
            return Err("the file is larger than expected".into());
        }
        file.write_all(&buf[..k]).map_err(|e| e.to_string())?;
        hash.update(&buf[..k]);
        if !progress(n) {
            return Err(crate::separate::CANCELLED.into());
        }
    }
    if n != DEMUCS.bytes {
        return Err("the download was cut short".into());
    }
    if hash.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>() != DEMUCS.sha256 {
        return Err("the file failed its integrity check".into());
    }
    file.sync_all().map_err(|e| e.to_string())
}

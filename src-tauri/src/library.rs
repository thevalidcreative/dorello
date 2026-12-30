//! Songs are ordinary folders: `<Music>/Dorello/<name> [<id>]/` holds song.json and one WAV file per part.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::separate::STEMS;
use crate::wav::{WavReader, WavWriter, RATE};

pub struct Library {
    pub root: PathBuf,
}

type Res<T> = Result<T, String>;

fn told(what: &str) -> impl Fn(io::Error) -> String + '_ {
    move |e| format!("{what}: {e}")
}

/// Ids and track names become file names, so nothing else gets through.
fn check_id(id: &str) -> Res<()> {
    if !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        Ok(())
    } else {
        Err("That is not a valid song.".into())
    }
}
fn check_track(track: &str) -> Res<()> {
    if track == "mix" || STEMS.contains(&track) {
        Ok(())
    } else {
        Err("That is not a valid track.".into())
    }
}

/// A folder name every system accepts.
pub fn safe_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || "\\/:*?\"<>|[]".contains(c) { ' ' } else { c }).collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let s: String = s.chars().take(60).collect();
    let s = s.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if s.is_empty() {
        "Song".into()
    } else {
        s
    }
}

/// Written next to the target and then swapped in, so a crash never leaves half a file.
fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes)?;
    fs::File::open(&tmp)?.sync_all().or_else(|e| if cfg!(windows) { Ok(()) } else { Err(e) })?;
    fs::rename(&tmp, path)
}

impl Library {
    /// The folder holding a song. The id in brackets finds it, so people may rename the rest.
    pub fn folder(&self, id: &str) -> Res<Option<PathBuf>> {
        check_id(id)?;
        let end = format!("[{id}]");
        let Ok(dir) = fs::read_dir(&self.root) else { return Ok(None) };
        Ok(dir.flatten().map(|e| e.path()).find(|p| p.is_dir() && p.file_name().is_some_and(|n| n.to_string_lossy().ends_with(&end))))
    }

    fn existing(&self, id: &str) -> Res<PathBuf> {
        self.folder(id)?.ok_or_else(|| "This song's folder is missing.".into())
    }

    /// Every song, newest change first, without the note lists the overview doesn't need.
    pub fn list(&self) -> Res<Vec<Value>> {
        let dir = match fs::read_dir(&self.root) {
            Ok(d) => d,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(told("The song folder can't be read")(e)),
        };
        let mut songs: Vec<Value> = dir
            .flatten()
            .filter_map(|e| serde_json::from_slice::<Value>(&fs::read(e.path().join("song.json")).ok()?).ok())
            .filter(|p| p["id"].as_str().is_some_and(|id| check_id(id).is_ok()))
            .map(|mut p| {
                if let Some(a) = p["analysis"].as_object_mut() {
                    for k in ["notes", "drums", "chords"] {
                        a.insert(k.into(), Value::Array(vec![]));
                    }
                }
                p
            })
            .collect();
        songs.sort_by(|a, b| b["updatedAt"].as_f64().unwrap_or(0.0).total_cmp(&a["updatedAt"].as_f64().unwrap_or(0.0)));
        Ok(songs)
    }

    pub fn load(&self, id: &str) -> Res<Option<String>> {
        let Some(dir) = self.folder(id)? else { return Ok(None) };
        match fs::read_to_string(dir.join("song.json")) {
            Ok(s) => Ok(Some(s)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(told("The song can't be read")(e)),
        }
    }

    pub fn save(&self, json: &str) -> Res<()> {
        let v: Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let id = v["id"].as_str().ok_or("The song has no id.")?;
        let dir = match self.folder(id)? {
            Some(d) => d,
            None => self.root.join(format!("{} [{id}]", safe_name(v["name"].as_str().unwrap_or("")))),
        };
        let e = told("The song could not be saved");
        fs::create_dir_all(&dir).map_err(&e)?;
        write_whole(&dir.join("song.json"), json.as_bytes()).map_err(&e)
    }

    /// Deleted songs go to the system's bin, where they can be restored.
    pub fn delete(&self, id: &str) -> Res<()> {
        match self.folder(id)? {
            Some(d) => trash::delete(d).map_err(|e| format!("The song could not be moved to the bin: {e}")),
            None => Ok(()),
        }
    }

    pub fn track(&self, id: &str, track: &str) -> Res<PathBuf> {
        check_track(track)?;
        Ok(self.existing(id)?.join(format!("{track}.wav")))
    }

    pub fn gains(&self, id: &str) -> Res<serde_json::Map<String, Value>> {
        let p = self.existing(id)?.join("audio.json");
        Ok(fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default())
    }

    pub fn set_gains(&self, id: &str, tracks: &[&str], gain: f32) -> Res<()> {
        let mut g = self.gains(id)?;
        for t in tracks {
            g.insert((*t).into(), gain.into());
        }
        write_whole(&self.existing(id)?.join("audio.json"), &serde_json::to_vec(&g).unwrap_or_default()).map_err(told("The audio could not be saved"))
    }

    /// `planar` is the left channel followed by the right one, as 16-bit little-endian samples.
    pub fn save_track(&self, id: &str, track: &str, gain: f32, planar: &[u8]) -> Res<()> {
        let path = self.track(id, track)?;
        if planar.len() % 4 != 0 || !(gain > 0.0 && gain <= 8.0) {
            return Err("The audio is damaged.".into());
        }
        let e = told("The audio could not be saved");
        let tmp = path.with_extension("tmp");
        let (l, r) = planar.split_at(planar.len() / 2);
        let mut w = WavWriter::create(&tmp).map_err(&e)?;
        for (l, r) in l.chunks(1 << 17).zip(r.chunks(1 << 17)) {
            let block: Vec<i16> = l.chunks_exact(2).zip(r.chunks_exact(2)).flat_map(|(a, b)| [i16::from_le_bytes([a[0], a[1]]), i16::from_le_bytes([b[0], b[1]])]).collect();
            w.write(&block).map_err(&e)?;
        }
        w.finish().map_err(&e)?;
        fs::rename(&tmp, &path).map_err(&e)?;
        self.set_gains(id, &[track], gain)
    }

    /// The tracks a song has, with the gain that restores their level.
    pub fn tracks(&self, id: &str) -> Res<Vec<(String, f64)>> {
        let g = self.gains(id)?;
        let dir = self.existing(id)?;
        Ok(["mix"].iter().chain(STEMS.iter()).filter(|t| dir.join(format!("{t}.wav")).is_file()).map(|t| (t.to_string(), g.get(*t).and_then(Value::as_f64).unwrap_or(1.0))).collect())
    }

    pub fn load_track(&self, id: &str, track: &str) -> Res<Vec<u8>> {
        let e = told("The audio can't be read");
        let mut w = WavReader::open(&self.track(id, track)?).map_err(&e)?;
        let n = w.frames as usize * 2;
        let mut out = vec![0u8; n * 2];
        let (l, r) = out.split_at_mut(n);
        let mut at = 0;
        loop {
            let x = w.read(1 << 16).map_err(&e)?;
            if x.is_empty() {
                return Ok(out);
            }
            for f in x.chunks_exact(2) {
                l[at..at + 2].copy_from_slice(&f[0].to_le_bytes());
                r[at..at + 2].copy_from_slice(&f[1].to_le_bytes());
                at += 2;
            }
        }
    }

    /// Bytes on disk used by all songs.
    pub fn usage(&self) -> u64 {
        let files = |p: &Path| fs::read_dir(p).into_iter().flatten().flatten().collect::<Vec<_>>();
        files(&self.root).iter().flat_map(|d| files(&d.path())).filter_map(|f| f.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum()
    }

    /// Seconds of audio in a WAV track.
    pub fn seconds(&self, id: &str) -> Res<f64> {
        WavReader::open(&self.track(id, "mix")?).map(|w| w.frames as f64 / RATE as f64).map_err(told("The audio can't be read"))
    }
}

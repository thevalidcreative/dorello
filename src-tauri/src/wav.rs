//! Streaming 16-bit stereo WAV files at 44.1 kHz. Songs are never held in memory whole.
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;

pub const RATE: u32 = 44_100;
/// The RIFF size field is 32 bits wide, which allows about 6.7 hours.
pub const MAX_FRAMES: u64 = (u32::MAX as u64 - 44) / 4;

pub struct WavReader {
    file: BufReader<File>,
    start: u64,
    pub frames: u64,
}

fn bad(m: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, m)
}

impl WavReader {
    pub fn open(path: &Path) -> io::Result<Self> {
        let mut file = BufReader::with_capacity(1 << 18, File::open(path)?);
        let len = file.get_ref().metadata()?.len();
        let mut head = [0u8; 12];
        file.read_exact(&mut head)?;
        if &head[..4] != b"RIFF" || &head[8..] != b"WAVE" {
            return Err(bad("not a WAV file"));
        }
        let (mut at, mut format_ok) = (12u64, false);
        loop {
            let mut h = [0u8; 8];
            file.seek(SeekFrom::Start(at))?;
            file.read_exact(&mut h)?;
            let size = u32::from_le_bytes([h[4], h[5], h[6], h[7]]) as u64;
            at += 8;
            match &h[..4] {
                b"fmt " => {
                    let mut f = [0u8; 16];
                    file.read_exact(&mut f)?;
                    let u16_at = |i: usize| u16::from_le_bytes([f[i], f[i + 1]]);
                    let rate = u32::from_le_bytes([f[4], f[5], f[6], f[7]]);
                    format_ok = u16_at(0) == 1 && u16_at(2) == 2 && u16_at(14) == 16 && rate == RATE;
                }
                b"data" => {
                    if !format_ok {
                        return Err(bad("expected 16-bit stereo at 44.1 kHz"));
                    }
                    let size = size.min(len.saturating_sub(at));
                    file.seek(SeekFrom::Start(at))?;
                    return Ok(Self { file, start: at, frames: size / 4 });
                }
                _ => {}
            }
            at += size + (size & 1);
        }
    }

    pub fn rewind(&mut self) -> io::Result<()> {
        self.file.seek(SeekFrom::Start(self.start)).map(|_| ())
    }

    /// Reads up to `n` interleaved frames; an empty result is the end of the song.
    pub fn read(&mut self, n: usize) -> io::Result<Vec<i16>> {
        let done = (self.file.stream_position()? - self.start) / 4;
        let n = (n as u64).min(self.frames - done.min(self.frames)) as usize;
        let mut raw = vec![0u8; n * 4];
        self.file.read_exact(&mut raw)?;
        Ok(raw.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect())
    }
}

pub struct WavWriter {
    file: BufWriter<File>,
    frames: u64,
}

impl WavWriter {
    pub fn create(path: &Path) -> io::Result<Self> {
        let mut file = BufWriter::with_capacity(1 << 18, File::create(path)?);
        file.write_all(&header(0))?;
        Ok(Self { file, frames: 0 })
    }

    pub fn write(&mut self, interleaved: &[i16]) -> io::Result<()> {
        self.frames += interleaved.len() as u64 / 2;
        if self.frames > MAX_FRAMES {
            return Err(bad("the recording is too long for a WAV file"));
        }
        let mut raw = Vec::with_capacity(interleaved.len() * 2);
        for v in interleaved {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        self.file.write_all(&raw)
    }

    pub fn finish(mut self) -> io::Result<()> {
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&header(self.frames))?;
        self.file.flush()?;
        self.file.get_ref().sync_all()
    }
}

fn header(frames: u64) -> Vec<u8> {
    let data = (frames * 4) as u32;
    let mut h = Vec::with_capacity(44);
    h.extend_from_slice(b"RIFF");
    h.extend_from_slice(&(data + 36).to_le_bytes());
    h.extend_from_slice(b"WAVEfmt ");
    h.extend_from_slice(&16u32.to_le_bytes());
    h.extend_from_slice(&1u16.to_le_bytes());
    h.extend_from_slice(&2u16.to_le_bytes());
    h.extend_from_slice(&RATE.to_le_bytes());
    h.extend_from_slice(&(RATE * 4).to_le_bytes());
    h.extend_from_slice(&4u16.to_le_bytes());
    h.extend_from_slice(&16u16.to_le_bytes());
    h.extend_from_slice(b"data");
    h.extend_from_slice(&data.to_le_bytes());
    h
}

//! Decodes files that the system's web view cannot, such as AAC on a Linux without extra codecs.
use std::io::Cursor;

use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error;
use symphonia::core::formats::{probe::Hint, TrackType};
use symphonia::core::io::MediaSourceStream;

#[derive(Default)]
pub struct Decoded {
    pub rate: u32,
    /// One or two channels; others are left out.
    pub channels: Vec<Vec<f32>>,
}

pub fn decode(bytes: Vec<u8>) -> Result<Decoded, String> {
    let e = |e: Error| e.to_string();
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut format = symphonia::default::get_probe().probe(&Hint::new(), source, Default::default(), Default::default()).map_err(e)?;
    let track = format.default_track(TrackType::Audio).ok_or("no audio")?;
    let id = track.id;
    let params = track.codec_params.as_ref().and_then(|p| p.audio()).ok_or("no audio")?;
    let mut decoder = symphonia::default::get_codecs().make_audio_decoder(params, &AudioDecoderOptions::default()).map_err(e)?;
    let mut out = Decoded::default();
    let mut block: Vec<f32> = Vec::new();
    while let Ok(Some(packet)) = format.next_packet() {
        if packet.track_id != id {
            continue;
        }
        // Damaged packets are left out.
        let audio = match decoder.decode(&packet) {
            Ok(a) => a,
            Err(Error::IoError(_) | Error::DecodeError(_)) => continue,
            Err(x) => return Err(x.to_string()),
        };
        let (rate, n) = (audio.spec().rate(), audio.spec().channels().count());
        if out.rate == 0 {
            out.rate = rate;
            out.channels = vec![Vec::new(); n.clamp(1, 2)];
        }
        if n == 0 || rate != out.rate {
            continue;
        }
        audio.copy_to_vec_interleaved(&mut block);
        for (c, to) in out.channels.iter_mut().enumerate() {
            to.extend(block.iter().skip(c.min(n - 1)).step_by(n));
        }
    }
    if out.channels.first().is_none_or(|c| c.is_empty()) {
        return Err("no audio".into());
    }
    Ok(out)
}

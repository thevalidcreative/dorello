import type { AudioMeta } from '../engine/types'
import type { PcmStereo } from '../engine/separation/demucs'
import { stft } from '../engine/dsp/fft'
import { rms, toDb } from '../engine/dsp/util'
import { readAiff } from './aiff'
import { readFlac } from './flac'
import { decodeAudio, desktop } from '../platform/desktop'

export const RATE = 44100
export interface Decoded { l: Float32Array; r: Float32Array; meta: AudioMeta }

const EXT = /\.(mp3|wav|wave|flac|aac|m4a|mp4|ogg|oga|opus|webm|aif|aiff|caf)$/i
export const looksLikeAudio = (f: File) => f.type.startsWith('audio/') || f.type === 'video/mp4' || EXT.test(f.name)

export async function decodeFile(file: File): Promise<Decoded> {
  if (!file.size) throw new Error('This file is empty.')
  const bytes = await file.arrayBuffer()
  let info: Partial<AudioMeta> = {}
  try {
    const { parseBlob } = await import('music-metadata')
    const m = await parseBlob(file, { duration: false, skipCovers: true })
    info = {
      sampleRate: m.format.sampleRate, channels: m.format.numberOfChannels, codec: m.format.codec ?? m.format.container,
      bitrate: m.format.bitrate, lossless: m.format.lossless, title: m.common.title, artist: m.common.artist,
    }
  } catch { /* Tags are optional; decoding decides whether the file is usable. */ }
  let buf: AudioBuffer
  try {
    buf = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(bytes)
  } catch {
    const other = await fallback(await file.arrayBuffer()).catch(() => null)
    if (!other) throw new Error(`${desktop ? 'Dorello' : 'Your browser'} can't decode ${file.name}. Convert it to WAV or MP3 and try again.`)
    buf = other
  }
  const l = buf.getChannelData(0)
  const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l
  if (buf.duration < 1) throw new Error('This recording is shorter than one second.')
  let peak = 0, clipped = 0
  for (let i = 0; i < l.length; i++) {
    const v = Math.max(Math.abs(l[i]), Math.abs(r[i]))
    if (v > peak) peak = v
    if (v >= 0.999) clipped++
  }
  return {
    l, r,
    meta: {
      fileName: file.name, title: info.title, artist: info.artist, duration: buf.duration, sampleRate: info.sampleRate ?? RATE, channels: info.channels ?? buf.numberOfChannels,
      codec: info.codec, bitrate: info.bitrate, lossless: info.lossless, peak, rms: toDb(rms(l)), clippedSamples: clipped, bandwidthHz: bandwidth(l),
    },
  }
}

/** For files the browser itself cannot open. `decodeAudioData` has emptied the first copy by now. */
async function fallback(bytes: ArrayBuffer): Promise<AudioBuffer | null> {
  const a = readAiff(bytes) ?? await readFlac(bytes) ?? (desktop ? await decodeAudio(bytes) : null)
  if (!a) return null
  const ctx = new OfflineAudioContext(2, Math.ceil((a.channels[0].length * RATE) / a.rate), RATE)
  const src = ctx.createBufferSource()
  src.buffer = ctx.createBuffer(Math.min(2, a.channels.length), a.channels[0].length, a.rate)
  for (let c = 0; c < src.buffer.numberOfChannels; c++) src.buffer.copyToChannel(a.channels[c], c)
  src.connect(ctx.destination); src.start()
  return ctx.startRendering()
}

/** Highest frequency within 65 dB of the loudest one, averaged over excerpts. Lossy encoders cut this early. */
function bandwidth(x: Float32Array): number {
  const n = 2048
  const acc = new Float64Array(n / 2 + 1)
  for (let k = 0; k < 12; k++) {
    const s = Math.floor(((k + 0.5) / 12) * Math.max(0, x.length - n * 8))
    const S = stft(x.subarray(s, s + n * 8), n, n, RATE)
    for (let t = 0; t < S.frames; t++) for (let b = 0; b < S.bins; b++) acc[b] += S.data[t * S.bins + b]
  }
  const max = Math.max(...acc)
  for (let b = acc.length - 1; b > 0; b--) if (acc[b] > max * 10 ** (-65 / 20)) return (b * RATE) / n
  return 0
}

export function toPcm(l: Float32Array, r: Float32Array, shared: boolean): PcmStereo {
  const mk = (x: Float32Array) => {
    const out = new Int16Array(shared ? new SharedArrayBuffer(x.length * 2) : new ArrayBuffer(x.length * 2))
    for (let i = 0; i < x.length; i++) { const v = Math.round(x[i] * 32767); out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v }
    return out
  }
  return { l: mk(l), r: mk(r), gain: 1 }
}

import { stft } from '../dsp/fft'
import { median } from '../dsp/util'

export interface OnsetCurve { dt: number; strength: Float32Array; times: number[]; strengths: number[] }

/** Half-wave-rectified log-spectral flux with an adaptive threshold. */
export function detectOnsets(x: Float32Array, sr: number, o: { size?: number; hop?: number; fmin?: number; fmax?: number; delta?: number; minGap?: number } = {}): OnsetCurve {
  const size = o.size ?? 1024, hop = o.hop ?? 220
  const S = stft(x, size, hop, sr)
  const b0 = Math.max(1, Math.floor(((o.fmin ?? 30) * size) / sr))
  const b1 = Math.min(S.bins - 1, Math.ceil(((o.fmax ?? sr / 2) * size) / sr))
  let ref = 0
  for (let i = 0; i < S.data.length; i++) if (S.data[i] > ref) ref = S.data[i]
  const g = 1000 / (ref || 1)
  const flux = new Float32Array(S.frames)
  for (let t = 2; t < S.frames; t++) {
    let s = 0
    for (let b = b0; b <= b1; b++) {
      const v = Math.log1p(g * S.data[t * S.bins + b]) - Math.log1p(g * S.data[(t - 2) * S.bins + b])
      if (v > 0) s += v
    }
    flux[t] = s / (b1 - b0 + 1)
  }
  const dt = hop / sr
  const w = Math.round(0.15 / dt), gap = Math.round((o.minGap ?? 0.05) / dt)
  const times: number[] = [], strengths: number[] = []
  let last = -1e9
  for (let t = 1; t < S.frames - 1; t++) {
    if (flux[t] < flux[t - 1] || flux[t] < flux[t + 1]) continue
    const a = Math.max(0, t - w), b = Math.min(S.frames, t + w)
    if (flux[t] < median(flux.subarray(a, b)) * 1.5 + (o.delta ?? 0.12) || t - last < gap) continue
    times.push(t * dt); strengths.push(flux[t]); last = t
  }
  return { dt, strength: flux, times, strengths }
}

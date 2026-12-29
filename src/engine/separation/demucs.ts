import type { StemId } from '../types'
import type { Infer, Progress } from '../models/infer'

export const DEMUCS_SR = 44100
export const DEMUCS_SEGMENT = 343980
export const DEMUCS_STEMS: StemId[] = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano']

/** Stereo 16-bit audio, planar. `gain` maps full-scale int16 back to the original level. */
export interface PcmStereo { l: Int16Array; r: Int16Array; gain: number }

/** Stems can overshoot the mix slightly, so they are stored with 6 dB of headroom. */
export const STEM_GAIN = 2

/**
 * Chunked HT-Demucs inference. Segments overlap by 25% and are cross-faded, so notes that straddle a
 * boundary survive. Only the overlap is held as float; finished audio goes straight to int16.
 */
export async function separate(
  l: Float32Array, r: Float32Array, model: Infer,
  opts: { alloc?: (samples: number) => Int16Array; onProgress?: Progress; overlap?: number } = {},
): Promise<Record<StemId, PcmStereo>> {
  const n = l.length
  const alloc = opts.alloc ?? ((k: number) => new Int16Array(k))
  const N = DEMUCS_SEGMENT
  const ov = Math.floor(N * (opts.overlap ?? 0.25))
  const stride = N - ov
  const S = DEMUCS_STEMS.length

  // Same normalisation as the reference implementation: zero mean, unit deviation of the mono mix.
  let mean = 0
  for (let i = 0; i < n; i++) mean += (l[i] + r[i]) / 2
  mean /= Math.max(1, n)
  let v = 0
  for (let i = 0; i < n; i++) v += ((l[i] + r[i]) / 2 - mean) ** 2
  const std = Math.sqrt(v / Math.max(1, n)) + 1e-8

  const out = DEMUCS_STEMS.map(() => ({ l: alloc(n), r: alloc(n), gain: STEM_GAIN }))
  const tail = new Float32Array(S * 2 * ov)
  const chunks = Math.max(1, Math.ceil((n - ov) / stride))
  const toInt = 32767 / STEM_GAIN
  for (let c = 0; c < chunks; c++) {
    const start = c * stride
    const x = new Float32Array(2 * N)
    const len = Math.min(N, n - start)
    for (let i = 0; i < len; i++) { x[i] = (l[start + i] - mean) / std; x[N + i] = (r[start + i] - mean) / std }
    const res = await model.run({ [model.inputs[0]]: { data: x, dims: [1, 2, N] } })
    const y = res[model.outputs[0]].data
    const last = c === chunks - 1
    for (let s = 0; s < S; s++) for (let ch = 0; ch < 2; ch++) {
      const src = (s * 2 + ch) * N
      const t = (s * 2 + ch) * ov
      const dst = ch ? out[s].r : out[s].l
      const end = last ? len : stride
      for (let i = 0; i < end; i++) {
        let val = y[src + i]
        if (c > 0 && i < ov) { const w = (i + 0.5) / ov; val = val * w + tail[t + i] * (1 - w) }
        const q = Math.round((val * std + (s === 0 ? mean : 0)) * toInt)
        dst[start + i] = q > 32767 ? 32767 : q < -32768 ? -32768 : q
      }
      if (!last) for (let i = 0; i < ov; i++) tail[t + i] = y[src + stride + i]
    }
    opts.onProgress?.((c + 1) / chunks)
  }
  return Object.fromEntries(DEMUCS_STEMS.map((id, i) => [id, out[i]])) as Record<StemId, PcmStereo>
}

export function pcmToMono(p: PcmStereo): Float32Array {
  const out = new Float32Array(p.l.length)
  const k = p.gain / 32767 / 2
  for (let i = 0; i < out.length; i++) out[i] = (p.l[i] + p.r[i]) * k
  return out
}

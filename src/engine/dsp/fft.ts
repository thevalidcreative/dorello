/** In-place radix-2 complex FFT with precomputed tables. */
export class FFT {
  readonly size: number
  private cos: Float64Array
  private sin: Float64Array
  private rev: Uint32Array
  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) throw new Error(`FFT size must be a power of two, got ${size}`)
    this.size = size
    this.cos = new Float64Array(size / 2)
    this.sin = new Float64Array(size / 2)
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size)
      this.sin[i] = Math.sin((2 * Math.PI * i) / size)
    }
    const bits = Math.log2(size)
    this.rev = new Uint32Array(size)
    for (let i = 0; i < size; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1)
      this.rev[i] = r >>> 0
    }
  }
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.size
    const { cos, sin, rev } = this
    for (let i = 0; i < n; i++) {
      const j = rev[i]
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t
        t = im[i]; im[i] = im[j]; im[j] = t
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1
      const step = n / len
      for (let i = 0; i < n; i += len) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = cos[t]
          const wi = inverse ? sin[t] : -sin[t]
          const a = i + k
          const b = a + half
          const xr = re[b] * wr - im[b] * wi
          const xi = re[b] * wi + im[b] * wr
          re[b] = re[a] - xr; im[b] = im[a] - xi
          re[a] += xr; im[a] += xi
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n }
  }
}

export function hann(n: number): Float32Array {
  const w = new Float32Array(n)
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)
  return w
}

export interface Spectrogram { data: Float32Array; frames: number; bins: number; hop: number; size: number; sampleRate: number }

const reflect = (i: number, n: number) => {
  if (n === 1) return 0
  const p = 2 * (n - 1)
  i = ((i % p) + p) % p
  return i < n ? i : p - i
}

/** Centred magnitude STFT (reflect padding), row-major [frame][bin]. */
export function stft(x: Float32Array, size: number, hop: number, sampleRate: number): Spectrogram {
  const fft = new FFT(size)
  const win = hann(size)
  const frames = 1 + Math.floor(x.length / hop)
  const bins = size / 2 + 1
  const data = new Float32Array(frames * bins)
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  const half = size / 2
  // Two real frames per complex transform.
  for (let f = 0; f < frames; f += 2) {
    const a = f * hop - half
    const b = a + hop
    for (let i = 0; i < size; i++) {
      const ia = a + i
      const ib = b + i
      re[i] = (ia >= 0 && ia < x.length ? x[ia] : x.length ? x[reflect(ia, x.length)] : 0) * win[i]
      im[i] = (ib >= 0 && ib < x.length ? x[ib] : x.length ? x[reflect(ib, x.length)] : 0) * win[i]
    }
    fft.transform(re, im)
    for (let k = 0; k < bins; k++) {
      const n = (size - k) % size
      const ar = (re[k] + re[n]) / 2, ai = (im[k] - im[n]) / 2
      data[f * bins + k] = Math.sqrt(ar * ar + ai * ai)
      if (f + 1 < frames) {
        const br = (im[k] + im[n]) / 2, bi = (re[n] - re[k]) / 2
        data[(f + 1) * bins + k] = Math.sqrt(br * br + bi * bi)
      }
    }
  }
  return { data, frames, bins, hop, size, sampleRate }
}

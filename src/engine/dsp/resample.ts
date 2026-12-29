/** Windowed-sinc resampler (Kaiser, ~80 dB stopband) with a rational polyphase table. */
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

function bessel(x: number) {
  let s = 1, t = 1
  for (let k = 1; k < 30; k++) { t *= (x / (2 * k)) ** 2; s += t }
  return s
}

export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x
  const g = gcd(from, to)
  const L = to / g, M = from / g
  const cutoff = Math.min(1, to / from) * 0.94
  const zeros = 24
  const half = Math.ceil(zeros / cutoff)
  const beta = 8
  const i0 = bessel(beta)
  const taps = 2 * half
  const table = new Float32Array(L * taps)
  for (let p = 0; p < L; p++) {
    let sum = 0
    for (let k = 0; k < taps; k++) {
      const t = k - half + 1 - p / L
      const u = t / half
      const w = Math.abs(u) < 1 ? bessel(beta * Math.sqrt(1 - u * u)) / i0 : 0
      const a = Math.PI * t * cutoff
      const v = (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a) * w
      table[p * taps + k] = v
      sum += v
    }
    for (let k = 0; k < taps; k++) table[p * taps + k] /= sum
  }
  const out = new Float32Array(Math.floor((x.length * L) / M))
  for (let i = 0; i < out.length; i++) {
    const pos = i * M
    const base = Math.floor(pos / L)
    const row = (pos % L) * taps
    let s = 0
    const j0 = base - half + 1
    const lo = Math.max(0, -j0), hi = Math.min(taps, x.length - j0)
    for (let k = lo; k < hi; k++) s += x[j0 + k] * table[row + k]
    out[i] = s
  }
  return out
}

export function toMono(l: Float32Array, r?: Float32Array): Float32Array {
  if (!r) return l
  const out = new Float32Array(l.length)
  for (let i = 0; i < l.length; i++) out[i] = (l[i] + r[i]) / 2
  return out
}

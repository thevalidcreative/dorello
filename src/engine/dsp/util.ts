export const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))
export const midiToFreq = (m: number) => 440 * 2 ** ((m - 69) / 12)
export const freqToMidi = (f: number) => 69 + 12 * Math.log2(f / 440)
export const mod = (a: number, n: number) => ((a % n) + n) % n

export function median(xs: ArrayLike<number>): number {
  if (!xs.length) return 0
  const s = Array.from(xs).sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
export function percentile(xs: ArrayLike<number>, p: number): number {
  if (!xs.length) return 0
  const s = Float64Array.from(xs).sort()
  return s[clamp(Math.floor(p * s.length), 0, s.length - 1)]
}
export function pearson(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = a.length
  let ma = 0, mb = 0
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i] }
  ma /= n; mb /= n
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0
}
export function rms(x: ArrayLike<number>, from = 0, to = x.length): number {
  from = Math.max(0, from | 0); to = Math.min(x.length, to | 0)
  let s = 0
  for (let i = from; i < to; i++) s += x[i] * x[i]
  return to > from ? Math.sqrt(s / (to - from)) : 0
}
export const toDb = (x: number) => 20 * Math.log10(Math.max(x, 1e-7))
/** Index of the last element <= t in an ascending array, or -1. */
export function bisect(xs: ArrayLike<number>, t: number): number {
  let lo = 0, hi = xs.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= t) lo = m + 1; else hi = m }
  return lo - 1
}
let counter = 0
export const uid = (p = 'n') => `${p}${(++counter).toString(36)}${Math.random().toString(36).slice(2, 7)}`

import { FFT } from '../dsp/fft'
import { clamp, freqToMidi, midiToFreq } from '../dsp/util'
import type { Progress } from '../models/infer'

/**
 * Probabilistic YIN (Mauch & Dixon 2014): YIN difference function, a distribution over thresholds,
 * and a Viterbi path through pitch states with voiced/unvoiced switching.
 */
export interface PitchTrack {
  dt: number
  /** Fractional MIDI pitch per frame; 0 when unvoiced. */
  midi: Float32Array
  /** Probability mass the thresholds assign to the chosen pitch. */
  voiced: Float32Array
}

const BINS = 5 // per semitone
/** Beta(2,18) over 0.01..1: the pYIN paper's prior with mean 0.1. */
const THRESH = (() => {
  const n = 100, w = new Float64Array(n)
  let s = 0
  for (let i = 0; i < n; i++) { const x = (i + 1) / n; w[i] = x * (1 - x) ** 17; s += w[i] }
  for (let i = 0; i < n; i++) w[i] /= s
  return w
})()

export function pyin(x: Float32Array, sr: number, o: { lo: number; hi: number; dt?: number; onProgress?: Progress }): PitchTrack {
  const hop = Math.round((o.dt ?? 0.01) * sr)
  const tauMax = Math.ceil(sr / midiToFreq(o.lo - 0.6))
  const tauMin = Math.max(2, Math.floor(sr / midiToFreq(o.hi + 0.6)))
  const W = Math.max(Math.round(tauMax * 1.25), Math.round(0.03 * sr))
  const need = W + tauMax + 1
  let size = 256
  while (size < need + W) size <<= 1
  const fft = new FFT(size)
  const re = new Float64Array(size), im = new Float64Array(size)
  const frames = Math.floor(x.length / hop) + 1
  const pitchStates = Math.round((o.hi - o.lo) * BINS) + 1
  const d = new Float64Array(tauMax + 2)
  const frameData: { bins: number[]; ps: number[]; midi: number[]; voiced: number }[] = []
  let floor = 0
  for (let i = 0; i < x.length; i++) floor += x[i] * x[i]
  floor = Math.sqrt(floor / Math.max(1, x.length)) * 0.03 + 1e-5

  const buf = new Float64Array(need)
  for (let f = 0; f < frames; f++) {
    const s0 = f * hop - (need >> 1)
    let e = 0
    for (let i = 0; i < need; i++) { const j = s0 + i; const v = j >= 0 && j < x.length ? x[j] : 0; buf[i] = v; e += v * v }
    const fd = { bins: [] as number[], ps: [] as number[], midi: [] as number[], voiced: 0 }
    frameData.push(fd)
    if (Math.sqrt(e / need) < floor) continue
    // Cross-correlation of the window with the full frame via one complex FFT.
    re.fill(0); im.fill(0)
    for (let i = 0; i < need; i++) re[i] = buf[i]
    for (let i = 0; i < W; i++) im[i] = buf[i]
    fft.transform(re, im)
    for (let k = 0; k <= size / 2; k++) {
      const n = (size - k) % size
      const ar = (re[k] + re[n]) / 2, ai = (im[k] - im[n]) / 2
      const br = (im[k] + im[n]) / 2, bi = (re[n] - re[k]) / 2
      const cr = ar * br + ai * bi, ci = ai * br - ar * bi
      re[k] = cr; im[k] = ci; re[n] = cr; im[n] = -ci
    }
    fft.transform(re, im, true)
    let p0 = 0
    for (let i = 0; i < W; i++) p0 += buf[i] * buf[i]
    let pt = p0, cum = 0
    d[0] = 1
    for (let t = 1; t <= tauMax + 1 && t + W <= need; t++) {
      pt += buf[t + W - 1] ** 2 - buf[t - 1] ** 2
      const df = Math.max(0, p0 + pt - 2 * re[t])
      cum += df
      d[t] = cum > 0 ? (df * t) / cum : 1
    }
    // Local minima with their threshold mass.
    let gt = tauMin, gv = Infinity
    const mins: number[] = []
    for (let t = tauMin; t < tauMax; t++) {
      if (d[t] < gv) { gv = d[t]; gt = t }
      if (d[t] < d[t - 1] && d[t] <= d[t + 1]) mins.push(t)
    }
    const mass = new Map<number, number>()
    for (let i = 0; i < 100; i++) {
      const th = (i + 1) / 100
      const m = mins.find((t) => d[t] < th)
      if (m !== undefined) mass.set(m, (mass.get(m) ?? 0) + THRESH[i])
      else mass.set(gt, (mass.get(gt) ?? 0) + THRESH[i] * 0.01)
    }
    for (const [t, p] of mass) {
      if (p < 1e-4) continue
      const a = d[t - 1], b = d[t], c = d[t + 1]
      const den = a - 2 * b + c
      const off = den > 0 ? clamp((a - c) / (2 * den), -0.5, 0.5) : 0
      const m = freqToMidi(sr / (t + off))
      const bin = Math.round((m - o.lo) * BINS)
      if (bin < 0 || bin >= pitchStates) continue
      fd.bins.push(bin); fd.ps.push(p); fd.midi.push(m); fd.voiced += p
    }
    if (f % 500 === 0) o.onProgress?.((f / frames) * 0.7)
  }

  // Viterbi over [voiced pitch bins | unvoiced]. The unvoiced state remembers no pitch.
  const P = pitchStates
  const REACH = 9
  const logT = new Float64Array(REACH + 1)
  for (let i = 0; i <= REACH; i++) logT[i] = Math.log((REACH + 1 - i) / (REACH + 1) ** 2)
  const stay = Math.log(0.99), sw = Math.log(0.01)
  const jump = Math.log(0.004 / P)
  const back = new Int16Array(frames * (P + 1))
  let cur = new Float64Array(P + 1).fill(Math.log(1 / (P + 1)))
  let nxt = new Float64Array(P + 1)
  const obs = new Float64Array(P)
  for (let f = 0; f < frames; f++) {
    const fd = frameData[f]
    obs.fill(1e-7)
    for (let i = 0; i < fd.bins.length; i++) {
      obs[fd.bins[i]] += fd.ps[i]
      if (fd.bins[i] > 0) obs[fd.bins[i] - 1] += fd.ps[i] * 0.3
      if (fd.bins[i] < P - 1) obs[fd.bins[i] + 1] += fd.ps[i] * 0.3
    }
    let bv = 0
    for (let k = 1; k < P; k++) if (cur[k] > cur[bv]) bv = k
    for (let k = 0; k < P; k++) {
      let best = cur[P] + sw - Math.log(P), bi = P
      const j = cur[bv] + jump
      if (j > best) { best = j; bi = bv }
      const a = Math.max(0, k - REACH), b = Math.min(P - 1, k + REACH)
      for (let q = a; q <= b; q++) {
        const v = cur[q] + logT[Math.abs(q - k)] + stay
        if (v > best) { best = v; bi = q }
      }
      nxt[k] = best + Math.log(obs[k])
      back[f * (P + 1) + k] = bi
    }
    const u1 = cur[bv] + sw, u2 = cur[P] + stay
    back[f * (P + 1) + P] = u1 > u2 ? bv : P
    nxt[P] = Math.max(u1, u2) + Math.log(Math.max(1e-7, (1 - Math.min(1, fd.voiced)) * 0.5 + 1e-3))
    const t = cur; cur = nxt; nxt = t
    if (f % 500 === 0) o.onProgress?.(0.7 + (f / frames) * 0.3)
  }
  let s = 0
  for (let k = 1; k <= P; k++) if (cur[k] > cur[s]) s = k
  const midi = new Float32Array(frames), voiced = new Float32Array(frames)
  for (let f = frames - 1; f >= 0; f--) {
    if (s < P) {
      const fd = frameData[f]
      let m = o.lo + s / BINS, p = 0
      for (let i = 0; i < fd.bins.length; i++) if (Math.abs(fd.bins[i] - s) <= 2 && fd.ps[i] > p) { p = fd.ps[i]; m = fd.midi[i] }
      midi[f] = m; voiced[f] = Math.min(1, p)
    }
    s = back[f * (P + 1) + s]
  }
  return { dt: hop / sr, midi, voiced }
}

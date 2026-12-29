import type { Beat, RhythmResult } from '../types'
import type { Infer, Progress } from '../models/infer'
import { stft } from '../dsp/fft'
import { clamp, median } from '../dsp/util'

/** Beat This! (Foscarin et al., ISMIR 2024, MIT) features, inference and post-processing. */
export const BEAT_SR = 22050
const HOP = 441, NFFT = 1024, MELS = 128, FPS = 50, CHUNK = 1500, BORDER = 6

const hzToMel = (f: number) => (f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27))
const melToHz = (m: number) => (m < 15 ? m * (200 / 3) : 1000 * Math.exp((m - 15) * (Math.log(6.4) / 27)))

/** log1p(1000 · Slaney-scale mel magnitude), 30 Hz–11 kHz, 50 frames per second. */
export function beatLogMel(x: Float32Array): { data: Float32Array; frames: number } {
  const S = stft(x, NFFT, HOP, BEAT_SR)
  const lo = hzToMel(30), hi = hzToMel(11000)
  const pts = Array.from({ length: MELS + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (MELS + 1)))
  const bank = Array.from({ length: MELS }, (_, m) => {
    const w: [number, number][] = []
    for (let b = 0; b < S.bins; b++) {
      const f = (b * BEAT_SR) / 2 / (S.bins - 1)
      const v = Math.min((f - pts[m]) / (pts[m + 1] - pts[m]), (pts[m + 2] - f) / (pts[m + 2] - pts[m + 1]))
      if (v > 0) w.push([b, v])
    }
    return w
  })
  const out = new Float32Array(S.frames * MELS)
  const norm = 1000 / Math.sqrt(NFFT)
  for (let t = 0; t < S.frames; t++) for (let m = 0; m < MELS; m++) {
    let s = 0
    for (const [b, w] of bank[m]) s += w * S.data[t * S.bins + b]
    out[t * MELS + m] = Math.log1p(norm * s)
  }
  return { data: out, frames: S.frames }
}

export async function trackBeats(x: Float32Array, model: Infer, onProgress?: Progress): Promise<{ beats: number[]; downbeats: number[]; downLogits: number[] }> {
  const { data, frames } = beatLogMel(x)
  const beat = new Float32Array(frames).fill(-1000), down = new Float32Array(frames).fill(-1000)
  const starts: number[] = []
  for (let s = -BORDER; s < frames - BORDER; s += CHUNK - 2 * BORDER) starts.push(s)
  if (frames > CHUNK - 2 * BORDER) starts[starts.length - 1] = frames - (CHUNK - BORDER)
  // Later chunks first, so that the earliest prediction wins where chunks overlap.
  for (let c = starts.length - 1; c >= 0; c--) {
    const s = starts[c]
    const buf = new Float32Array(CHUNK * MELS)
    const a = Math.max(0, s), z = Math.min(frames, s + CHUNK)
    buf.set(data.subarray(a * MELS, z * MELS), (a - s) * MELS)
    const r = await model.run({ [model.inputs[0]]: { data: buf, dims: [1, CHUNK, MELS] } })
    const B = r[model.outputs[0]].data, D = r[model.outputs[1]].data
    for (let i = BORDER; i < CHUNK - BORDER; i++) if (s + i >= 0 && s + i < frames) { beat[s + i] = B[i]; down[s + i] = D[i] }
    onProgress?.((starts.length - c) / starts.length)
  }
  const peaks = (l: Float32Array) => {
    const p: number[] = []
    for (let i = 0; i < l.length; i++) {
      if (l[i] <= 0) continue
      let m = true
      for (let j = Math.max(0, i - 3); j <= Math.min(l.length - 1, i + 3); j++) if (l[j] > l[i]) m = false
      if (!m) continue
      if (p.length && i - p[p.length - 1] <= 1) p[p.length - 1] = (p[p.length - 1] + i) / 2
      else {
        // Parabolic interpolation refines the 20 ms grid.
        const a = l[i - 1] ?? l[i], b = l[i], cc = l[i + 1] ?? l[i], den = a - 2 * b + cc
        p.push(i + (den < 0 ? clamp((a - cc) / (2 * den), -0.5, 0.5) : 0))
      }
    }
    return p.map((i) => i / FPS)
  }
  const beats = peaks(beat)
  const downs = [...new Set(peaks(down).map((d) => beats.reduce((b, t, i) => (Math.abs(t - d) < Math.abs(beats[b] - d) ? i : b), 0)))]
  const downLogits = beats.map((t) => { const i = Math.round(t * FPS); return Math.max(down[i] ?? -10, down[i - 1] ?? -10, down[i + 1] ?? -10) })
  return { beats, downbeats: beats.length ? downs.map((i) => beats[i]) : [], downLogits }
}

/** Build the bar grid. Isolated downbeat mistakes are voted down by the prevailing metre and phase. */
export function buildRhythm(beats: number[], downLogits: number[], onsets: number[], duration: number, source: RhythmResult['source']): RhythmResult {
  const ibis = beats.slice(1).map((t, i) => t - beats[i])
  const med = median(ibis) || 0.5
  const steady = ibis.filter((d) => Math.abs(d - med) < 0.08 * med)
  const bpm = steady.length ? 60 / (steady.reduce((a, b) => a + b, 0) / steady.length) : 0
  const p = downLogits.map((l) => 1 / (1 + Math.exp(-clamp(l, -8, 8))))
  // Score each metre by how well its best phase separates downbeats from other beats, in 32-beat windows.
  const metres = [2, 3, 4, 5, 6, 7]
  const scored = metres.map((m) => {
    let s = 0, w = 0
    for (let a = 0; a < p.length; a += 32) {
      const seg = p.slice(a, a + 32)
      if (seg.length < m * 2 && p.length > m * 2) continue
      let best = -Infinity
      for (let ph = 0; ph < m; ph++) {
        let on = 0, off = 0, c = 0, d = 0
        seg.forEach((v, i) => { if (i % m === ph) { on += v; c++ } else { off += v; d++ } })
        best = Math.max(best, (c ? on / c : 0) - (d ? off / d : 0))
      }
      s += best * seg.length; w += seg.length
    }
    return { m, s: w ? s / w : 0 }
  }).sort((a, b) => b.s - a.s)
  const strong = scored[0]?.s > 0.15
  const bpb = strong ? scored[0].m : 4
  // Viterbi over bar position: advancing is free, any other move costs.
  const n = beats.length
  const pos = new Array<number>(n).fill(0)
  if (n) {
    const lp = p.map((v) => Math.log(clamp(v, 0.02, 0.98))), lq = p.map((v) => Math.log(1 - clamp(v, 0.02, 0.98)))
    let v = Array.from({ length: bpb }, (_, k) => (k === 0 ? lp[0] : lq[0]))
    const back: number[][] = []
    for (let i = 1; i < n; i++) {
      const bi = v.indexOf(Math.max(...v))
      const b: number[] = []
      v = v.map((_, k) => {
        const q = (k + bpb - 1) % bpb
        const jump = v[bi] - 9
        b[k] = v[q] >= jump ? q : bi
        return Math.max(v[q], jump) + (k === 0 ? lp[i] : lq[i])
      })
      back.push(b)
    }
    let k = v.indexOf(Math.max(...v))
    for (let i = n - 1; i >= 0; i--) { pos[i] = k; if (i) k = back[i - 1][k] }
  }
  const out: Beat[] = []
  let bar = pos[0] === 0 ? 0 : -1
  beats.forEach((time, i) => { if (i && pos[i] <= pos[i - 1]) bar++; else if (i === 0 && pos[0] === 0) bar = 0; out.push({ time, bar: Math.max(0, bar + (pos[0] === 0 ? 1 : 2)), beat: pos[i] + 1 }) })
  // Onset phases inside each beat reveal the feel.
  const h = { e: 0, s: 0, t1: 0, t2: 0 }
  let j = 0
  for (const o of onsets) {
    while (j < n - 2 && beats[j + 1] <= o) j++
    if (n < 2 || o < beats[0] || o > beats[n - 1]) continue
    const ph = (o - beats[j]) / (beats[j + 1] - beats[j])
    if (Math.abs(ph - 0.5) < 0.07) h.e++
    else if (Math.abs(ph - 0.25) < 0.05 || Math.abs(ph - 0.75) < 0.045) h.s++
    else if (Math.abs(ph - 1 / 3) < 0.04) h.t1++
    else if (Math.abs(ph - 2 / 3) < 0.04) h.t2++
  }
  const off = h.e + h.s + h.t1 + h.t2
  const subdivision = off < n * 0.15 ? 'quarter' : h.t2 > 2 * h.t1 && h.t1 + h.t2 > h.e + h.s ? 'swing' : h.t1 + h.t2 > h.e + h.s ? 'triplet' : h.s > 0.3 * off ? 'sixteenth' : 'eighth'
  return {
    bpm, stability: ibis.length ? steady.length / ibis.length : 0, beatsPerBar: bpb, beatUnit: bpb >= 6 ? 8 : 4,
    meterConfidence: strong ? clamp((scored[0].s - (scored.find((q) => q.m !== bpb && q.m * 2 !== bpb && bpb * 2 !== q.m)?.s ?? 0)) , 0, 1) : 0,
    beats: out.filter((b) => b.time <= duration), downbeats: out.filter((b) => b.beat === 1).map((b) => b.time), subdivision, source,
  }
}

/** Model-free fallback: autocorrelation tempo plus dynamic-programming beat tracking (Ellis 2007). */
export function dspBeats(strength: Float32Array, dt: number): { beats: number[]; bpm: number } {
  const n = strength.length
  let mean = 0
  for (const v of strength) mean += v / n
  const e = strength.map((v) => v - mean)
  let best = 0.5, bs = -Infinity
  for (let lag = Math.round(0.25 / dt); lag <= Math.round(1.5 / dt); lag++) {
    let s = 0
    for (let i = lag; i < n; i++) s += e[i] * e[i - lag]
    s *= Math.exp(-0.5 * (Math.log2((lag * dt) / 0.5) / 0.9) ** 2)
    if (s > bs) { bs = s; best = lag * dt }
  }
  const P = best / dt
  const sd = Math.sqrt(e.reduce((a, v) => a + v * v, 0) / n) || 1
  const score = new Float32Array(n), back = new Int32Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    let b = 0, bi = -1
    for (let j = Math.max(0, i - Math.round(2 * P)); j <= i - Math.round(P / 2); j++) {
      const s = score[j] - 100 * Math.log((i - j) / P) ** 2
      if (bi < 0 ? s > 0 : s > b) { b = s; bi = j }
    }
    score[i] = e[i] / sd + b; back[i] = bi
  }
  let k = 0
  for (let i = Math.max(0, n - Math.round(P)); i < n; i++) if (score[i] > score[k] || k === 0) k = i
  const beats: number[] = []
  while (k >= 0) { beats.push(k * dt); k = back[k] }
  return { beats: beats.reverse(), bpm: 60 / best }
}

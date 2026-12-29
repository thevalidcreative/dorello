import type { Section } from '../types'
import { clamp, pearson } from '../dsp/util'

/** Per-bar description of the song used for structure analysis. */
export interface BarFeatures { start: number; end: number; chroma: number[]; timbre: number[]; level: number; vocals: number; density: number }

const z = (rows: number[][]) => {
  const d = rows[0].length
  return Array.from({ length: d }, (_, j) => {
    const m = rows.reduce((s, r) => s + r[j], 0) / rows.length
    const sd = Math.sqrt(rows.reduce((s, r) => s + (r[j] - m) ** 2, 0) / rows.length) || 1
    return { m, sd }
  })
}

/**
 * Structure by novelty on a bar-level self-similarity matrix, then grouping of similar segments.
 * Labels are guesses from position, repetition, level and vocal activity, and are shown as such.
 */
export function findSections(bars: BarFeatures[]): Section[] {
  const n = bars.length
  if (n < 4) return n ? [{ start: bars[0].start, end: bars[n - 1].end, label: 'Whole song', group: 0, confidence: 1 }] : []
  const st = z(bars.map((b) => [...b.timbre, b.level, b.vocals, b.density]))
  const tim = bars.map((b) => [...b.timbre, b.level * 1, b.vocals, b.density].map((v, j) => (v - st[j].m) / st[j].sd))
  const cos = (a: number[], b: number[]) => { let s = 0, p = 0, q = 0; a.forEach((v, i) => { s += v * b[i]; p += v * v; q += b[i] * b[i] }); return s / (Math.sqrt(p * q) || 1) }
  const sim = (i: number, j: number) => 0.35 * pearson(bars[i].chroma, bars[j].chroma) + 0.65 * cos(tim[i], tim[j])
  const S = bars.map((_, i) => bars.map((__, j) => sim(i, j)))
  const K = n >= 24 ? 4 : 2
  const nov = bars.map((_, i) => {
    let s = 0, c = 0
    for (let a = -K; a < K; a++) for (let b = -K; b < K; b++) {
      const p = i + a, q = i + b
      if (p < 0 || q < 0 || p >= n || q >= n) continue
      s += (a < 0 === b < 0 ? 1 : -1) * S[p][q]; c++
    }
    return s / c
  })
  const mean = nov.reduce((a, b) => a + b, 0) / n
  const sd = Math.sqrt(nov.reduce((a, b) => a + (b - mean) ** 2, 0) / n)
  const cuts = [0]
  for (let i = 2; i <= n - 2; i++) {
    // Boundaries at multiples of four bars from the last one are far more common; ease their threshold.
    const need = mean + sd * ((i - cuts[cuts.length - 1]) % 4 === 0 ? 0.35 : 1.1)
    const peak = nov[i] >= Math.max(nov[i - 1], nov[i + 1] ?? -1, nov[i - 2] ?? -1, nov[i + 2] ?? -1)
    if (peak && nov[i] > need && i - cuts[cuts.length - 1] >= 2) cuts.push(i)
  }
  cuts.push(n)
  const segs = cuts.slice(0, -1).map((a, i) => ({ a, b: cuts[i + 1], g: -1 }))
  const segSim = (x: { a: number; b: number }, y: { a: number; b: number }) => {
    let s = 0, c = 0
    for (let i = x.a; i < x.b; i++) for (let j = y.a; j < y.b; j++) { s += S[i][j]; c++ }
    return s / c
  }
  let groups = 0
  segs.forEach((s, i) => {
    let best = -1, bv = 0.45
    for (let j = 0; j < i; j++) { const v = segSim(s, segs[j]); if (v > bv) { bv = v; best = segs[j].g } }
    s.g = best < 0 ? groups++ : best
  })
  const info = Array.from({ length: groups }, (_, g) => {
    const m = segs.filter((s) => s.g === g)
    const len = m.reduce((a, s) => a + s.b - s.a, 0)
    const avg = (f: (b: BarFeatures) => number) => m.reduce((a, s) => a + bars.slice(s.a, s.b).reduce((x, b) => x + f(b), 0), 0) / len
    return { g, count: m.length, len, level: avg((b) => b.level), voc: avg((b) => b.vocals), dens: avg((b) => b.density) }
  })
  const lv = info.map((i) => i.level), mx = Math.max(...lv), mn = Math.min(...lv)
  const energy = (i: (typeof info)[0]) => (mx > mn ? (i.level - mn) / (mx - mn) : 0) + 0.5 * i.dens + 0.4 * i.voc + 0.25 * Math.min(3, i.count)
  const ranked = [...info].sort((a, b) => energy(b) - energy(a))
  const chorus = ranked[0]
  const verse = info.filter((i) => i !== chorus).sort((a, b) => b.len + 4 * b.voc - (a.len + 4 * a.voc))[0]
  // Verse and chorus are defined by singing. Without it, repeated parts just get letters.
  const sung = bars.reduce((a, x) => a + x.vocals, 0) / bars.length > 0.2
  const own = (s: (typeof segs)[0], f: (b: BarFeatures) => number) => bars.slice(s.a, s.b).reduce((x, b) => x + f(b), 0) / (s.b - s.a)
  const lead = segs.length > 2 && segs[0].b - segs[0].a <= 8 && own(segs[0], (b) => b.vocals) < 0.3
    && own(segs[0], (b) => b.level) < segs.slice(1).reduce((a, s) => a + own(s, (b) => b.level), 0) / (segs.length - 1) - 1.5
  const letters = new Map<number, string>()
  return segs.map((s, i) => {
    const q = info[s.g]
    let label: string, c: number
    const last = i === segs.length - 1
    if (i === 0 && lead) { label = 'Intro'; c = 0.6 }
    else if (last && q !== chorus && s.b - s.a <= 8 && segs.length > 2 && q.count === 1) { label = 'Outro'; c = 0.6 }
    else if (!sung || groups < 2) { if (!letters.has(s.g)) letters.set(s.g, String.fromCharCode(65 + (letters.size % 26))); label = `Part ${letters.get(s.g)}`; c = 0.35 + 0.1 * Math.min(3, q.count - 1) }
    else if (q === chorus) { label = 'Chorus'; c = 0.35 + 0.15 * Math.min(2, q.count - 1) }
    else if (q === verse) { label = 'Verse'; c = 0.35 + 0.15 * Math.min(2, q.count - 1) }
    else { label = q.count === 1 && i > segs.length / 2 ? 'Bridge' : `Part ${String.fromCharCode(65 + s.g)}`; c = 0.35 }
    return { start: bars[s.a].start, end: bars[s.b - 1].end, label, group: s.g, confidence: clamp(c, 0, 1) }
  })
}

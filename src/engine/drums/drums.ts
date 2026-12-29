import type { DrumAnalysis, DrumClass, DrumHit, DrumPattern, RhythmResult } from '../types'
import type { Infer, Progress } from '../models/infer'
import { bisect, clamp, median, uid } from '../dsp/util'
import { stft } from '../dsp/fft'

/**
 * Magenta "Onsets and Frames" drum model (E-GMD checkpoint, Apache-2.0). It hears isolated drums,
 * so it runs on the separated stem.
 */
export const DRUM_SR = 44100
const CLASSES: { cls: DrumClass; gm: number }[] = [
  { cls: 'kick', gm: 36 }, { cls: 'snare', gm: 38 }, { cls: 'tom', gm: 48 }, { cls: 'hihat', gm: 42 },
  { cls: 'cymbal', gm: 51 }, { cls: 'cymbal', gm: 53 }, { cls: 'cymbal', gm: 49 }, { cls: 'other', gm: 75 },
]
export const DRUM_LABEL: Record<DrumClass, string> = { kick: 'Kick', snare: 'Snare', hihat: 'Hi-hat', tom: 'Toms', cymbal: 'Cymbals', other: 'Other perc.' }
export const DRUM_ORDER: DrumClass[] = ['cymbal', 'hihat', 'tom', 'snare', 'kick', 'other']

export async function transcribeDrums(x: Float32Array, model: Infer, onProgress?: Progress, threshold = 0.5): Promise<DrumHit[]> {
  const HOP = 441, BODY = 2000, CTX = 100
  const total = Math.floor(x.length / HOP) + 1
  // Bring quiet stems up to the level the model was trained on.
  let pk = 0
  for (let i = 0; i < x.length; i++) pk = Math.max(pk, Math.abs(x[i]))
  if (pk < 1e-3) return []
  const g = 0.9 / pk
  const hits: DrumHit[] = []
  for (let s = 0; s < total; s += BODY) {
    const a = Math.max(0, s - CTX), z = Math.min(total, s + BODY + CTX)
    const seg = x.slice(a * HOP, Math.min(x.length, z * HOP))
    if (seg.length < 2049) break
    for (let i = 0; i < seg.length; i++) seg[i] *= g
    const r = await model.run({ [model.inputs[0]]: { data: seg, dims: [1, seg.length] } })
    const P = r.onset_probs.data, V = r.velocity.data
    const F = Math.floor(P.length / 8)
    for (let c = 0; c < 8; c++) {
      let last = -9
      for (let f = 0; f < F; f++) {
        const p = P[f * 8 + c]
        if (p < (c === 1 ? threshold - 0.1 : threshold) || (f && P[(f - 1) * 8 + c] > p) || (f < F - 1 && P[(f + 1) * 8 + c] >= p)) continue
        const t = a + f
        if (t < s || t >= s + BODY || t - last < 4) continue
        last = t
        hits.push({ id: uid('d'), time: (t * HOP) / DRUM_SR, cls: CLASSES[c].cls, gm: CLASSES[c].gm, velocity: Math.max(1, Math.floor(clamp(V[f * 8 + c], 0, 1) * 127)), confidence: p })
      }
    }
    onProgress?.(Math.min(1, (s + BODY) / total))
  }
  return hits.sort((p, q) => p.time - q.time)
}

/**
 * The converted model rarely reports hi-hats, so cymbals come from the signal itself: attacks above
 * 7 kHz, split into closed hat, open hat and crash/ride by how long they ring. A hat struck exactly
 * with a snare is masked by the snare's own noise and is only reported when the high band is clearly
 * stronger than in the other snare hits.
 */
export function addCymbals(hits: DrumHit[], x: Float32Array): DrumHit[] {
  const hop = 220, size = 1024, sr = DRUM_SR, dt = hop / sr
  const S = stft(x, size, hop, sr)
  const band = (lo: number, hi: number) => {
    const a = Math.round((lo * size) / sr), b = Math.round((hi * size) / sr)
    const e = new Float32Array(S.frames)
    for (let t = 0; t < S.frames; t++) { let s = 0; for (let k = a; k <= b; k++) s += S.data[t * S.bins + k] ** 2; e[t] = Math.sqrt(s / (b - a + 1)) }
    return e
  }
  const hf = band(7000, 15000), mid = band(150, 1200)
  let top = 0
  for (const v of hf) top = Math.max(top, v)
  if (!top) return hits
  const after = (e: Float32Array, t: number) => { let m = 0; for (let i = t; i <= t + 5 && i < e.length; i++) m = Math.max(m, e[i]); return m }
  const near = (t: number, cls: DrumClass[], w: number) => hits.find((h) => cls.includes(h.cls) && Math.abs(h.time - t) < w)

  // Attacks: rise of the high band over the previous 15 ms.
  const rise = new Float32Array(S.frames)
  for (let t = 3; t < S.frames; t++) rise[t] = Math.max(0, Math.log10((hf[t] + top * 1e-3) / (Math.min(hf[t - 3], hf[t - 2]) + top * 1e-3)))
  const peaks: number[] = []
  for (let t = 3; t < S.frames - 1; t++) {
    if (rise[t] < 0.22 || rise[t] < rise[t - 1] || rise[t] < rise[t + 1]) continue
    if (after(hf, t) < top * 0.02) continue
    const p = peaks[peaks.length - 1]
    if (p !== undefined && (t - p) * dt < 0.06) { if (rise[t] > rise[p]) peaks[peaks.length - 1] = t } else peaks.push(t)
  }
  // Model snares with almost no body are hats it mislabelled.
  const body = median(hits.filter((h) => h.cls === 'snare').map((h) => after(mid, Math.round(h.time / dt))))
  hits = hits.filter((h) => {
    if (h.cls === 'hihat' || h.cls === 'cymbal') return !peaks.some((p) => Math.abs(p * dt - h.time) < 0.04)
    if (h.cls !== 'snare') return true
    const t = Math.round(h.time / dt)
    return !(after(mid, t) < 0.2 * body && after(hf, t) > 1.5 * after(mid, t))
  })
  const snareHf = median(hits.filter((h) => h.cls === 'snare').map((h) => after(hf, Math.round(h.time / dt))))
  const alone = peaks.filter((p) => !near(p * dt, ['kick', 'snare', 'tom'], 0.035)).map((p) => after(hf, p))
  const typical = median(alone) || top
  const out = [...hits]
  for (const p of peaks) {
    const t = Math.max(0, (p - 1) * dt), lv = after(hf, p)
    if (near(t, ['snare'], 0.035) && lv < 1.8 * snareHf) continue
    if (near(t, ['kick', 'tom'], 0.035) && lv < 0.35 * typical) continue
    // Ring: high-band level 80–220 ms later, relative to the attack.
    let ring = Infinity
    for (let i = p + Math.round(0.08 / dt); i < Math.min(S.frames, p + Math.round(0.22 / dt)); i++) ring = Math.min(ring, hf[i])
    const r = ring === Infinity ? 0 : ring / lv
    const cls: DrumClass = r > 0.3 && lv > 0.6 * typical ? 'cymbal' : 'hihat'
    out.push({ id: uid('d'), time: t, cls, gm: cls === 'cymbal' ? 49 : r > 0.12 ? 46 : 42, velocity: Math.round(clamp(100 * Math.sqrt(lv / typical), 20, 127)), confidence: clamp(1 - 0.22 / rise[p], 0.05, 0.98) })
  }
  return out.sort((a, b) => a.time - b.time)
}

/** Recurring bar patterns and the bars that break them (fills). */
export function analyseDrums(hits: DrumHit[], rhythm: RhythmResult): DrumAnalysis {
  const db = rhythm.downbeats
  const empty = { patterns: [], fills: [], barPattern: [] }
  if (hits.length < 4 || db.length < 2) return empty
  const steps = rhythm.beatsPerBar * 4
  const beats = rhythm.beats.map((b) => b.time)
  const bars: Partial<Record<DrumClass, number[]>>[] = db.map(() => ({}))
  for (const h of hits) {
    // Place the hit on the 16th grid of its beat, so tempo drift does not matter.
    const i = bisect(beats, h.time + 0.03)
    if (i < 0) continue
    const len = (beats[i + 1] ?? beats[i] + 60 / rhythm.bpm) - beats[i]
    let step = (rhythm.beats[i].beat - 1) * 4 + Math.round(((h.time - beats[i]) / len) * 4)
    let bar = bisect(db, beats[i] + 0.001)
    if (step >= steps) { step -= steps; bar++ }
    if (bar < 0 || bar >= bars.length || step < 0) continue
    const row = (bars[bar][h.cls] ??= new Array<number>(steps).fill(0))
    row[step] = Math.max(row[step], h.velocity)
  }
  const KEYS: DrumClass[] = ['kick', 'snare', 'hihat', 'tom', 'cymbal']
  const W: Record<string, number> = { kick: 1, snare: 1, hihat: 0.35, tom: 0.8, cymbal: 0.15 }
  const dist = (a: (typeof bars)[0], b: (typeof bars)[0]) => {
    let d = 0, t = 0
    for (const k of KEYS) for (let i = 0; i < steps; i++) {
      const p = a[k]?.[i] ? 1 : 0, q = b[k]?.[i] ? 1 : 0
      d += W[k] * Math.abs(p - q); t += W[k] * Math.max(p, q)
    }
    return t ? d / t : 0
  }
  const count = (b: (typeof bars)[0]) => KEYS.reduce((s, k) => s + (b[k]?.filter(Boolean).length ?? 0), 0)
  const patterns: DrumPattern[] = []
  const barPattern = bars.map((b, i) => {
    if (!count(b)) return -1
    let best = -1, bd = 0.3
    patterns.forEach((p, k) => { const d = dist(b, p.grid); if (d < bd) { bd = d; best = k } })
    if (best < 0) { patterns.push({ id: patterns.length, bars: [i], grid: b, steps }); return patterns.length - 1 }
    patterns[best].bars.push(i)
    return best
  })
  const fills: DrumAnalysis['fills'] = []
  barPattern.forEach((p, i) => {
    if (p < 0 || patterns[p].bars.length > 1) return
    const prev = barPattern[i - 1]
    if (prev === undefined || prev < 0) return
    // A fill adds snare/tom activity in the second half of a one-off bar.
    const late = (b: (typeof bars)[0]) => ['snare', 'tom'].reduce((s, k) => s + (b[k as DrumClass]?.slice(steps / 2).filter(Boolean).length ?? 0), 0)
    if (late(bars[i]) >= late(patterns[prev].grid) + 2) fills.push({ bar: i, start: db[i], end: db[i + 1] ?? db[i] + (db[i] - db[i - 1]) })
  })
  return { patterns: patterns.filter((p) => p.bars.length > 1).sort((a, b) => b.bars.length - a.bars.length), fills, barPattern }
}

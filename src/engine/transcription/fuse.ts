import type { Note, PitchedStemId } from '../types'
import { clamp, midiToFreq, rms, uid } from '../dsp/util'
import type { RawNote } from './basicPitch'
import { levelToVelocity } from './mono'

const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.min(a.end, b.end) - Math.max(a.start, b.start)

/**
 * Combine two independent detectors for a one-note-at-a-time part. pYIN supplies pitch contours; the
 * neural detector supplies evidence for octave, for re-attacks and for notes pYIN lost.
 * Confidence rises only where the two agree.
 */
export function fuseMono(seg: Note[], raw: RawNote[], x: Float32Array, sr: number, stem: PitchedStemId, onsets: number[], maxMidi = 127): Note[] {
  const out: Note[] = []
  for (const n of seg) {
    const len = n.end - n.start
    const over = raw.filter((r) => overlap(r, n) > 0.35 * Math.min(len, r.end - r.start))
    const same = over.filter((r) => r.midi === n.midi)
    // Octave check: pYIN can lock on to half or double the period.
    if (!same.length) {
      const oct = over.filter((r) => Math.abs(r.midi - n.midi) === 12 && r.amp > 0.45 && overlap(r, n) > 0.6 * len).sort((a, b) => b.amp - a.amp)[0]
      if (oct && n.confidence < 0.75) {
        const d = oct.midi - n.midi
        n.midi = oct.midi; n.freq = midiToFreq(oct.midi + n.cents / 100)
        if (n.contour) n.contour.cents = n.contour.cents.map((c) => (Math.abs(c) > 600 ? c - d * 100 : c))
        same.push(oct)
      }
    }
    const agree = same.reduce((s, r) => Math.max(s, r.amp * clamp(overlap(r, n) / len, 0, 1)), 0)
    n.confidence = clamp(0.5 * n.confidence + 0.5 * Math.min(1, agree * 1.4), 0, 1)
    // Re-attacks: a repeated note with no gap in the pitch track. Needs both a neural onset and a spectral one.
    const cuts = same.filter((r) => r.onset > 0.5 && r.start > n.start + 0.09 && r.start < n.end - 0.07 && onsets.some((t) => Math.abs(t - r.start) < 0.04)).map((r) => r.start).sort((a, b) => a - b)
    let s = n.start
    for (const c of [...cuts, n.end]) {
      if (c === n.end && s === n.start) { out.push(n); break }
      const dt = n.contour?.dt ?? 0.01
      const a = Math.round((s - n.start) / dt), b = Math.round((c - n.start) / dt)
      out.push({ ...n, id: uid(), start: s, end: c, contour: n.contour && { dt, cents: n.contour.cents.slice(a, b) } })
      s = c
    }
  }
  // Notes only the neural detector heard: accept when strong and when nothing else is sounding.
  for (const r of raw) {
    if (r.amp < 0.5 || r.onset < 0.5 || r.midi > maxMidi) continue
    if (out.some((n) => overlap(n, r) > 0.25 * (r.end - r.start))) continue
    out.push({ id: uid(), stem, midi: r.midi, freq: midiToFreq(r.midi), cents: 0, start: r.start, end: r.end, velocity: 64, confidence: clamp(0.6 * r.amp, 0, 1) })
  }
  out.sort((a, b) => a.start - b.start)
  for (let i = 1; i < out.length; i++) if (out[i - 1].end > out[i].start) out[i - 1].end = out[i].start
  const keep = out.filter((n) => n.end - n.start > 0.05 && n.confidence > 0.25)
  const lv = keep.map((n) => rms(x, n.start * sr, Math.min(n.end, n.start + 0.2) * sr))
  const peak = Math.max(1e-6, ...lv)
  keep.forEach((n, i) => { n.velocity = levelToVelocity(lv[i] / peak) })
  return keep
}

import type { Note, PitchedStemId } from '../types'
import { stft, type Spectrogram } from '../dsp/fft'
import { clamp, midiToFreq, percentile, rms, uid } from '../dsp/util'
import type { RawNote } from './basicPitch'
import { levelToVelocity, markArticulations } from './mono'
import type { PitchTrack } from './pyin'

export interface RefineStats { harmonicsRemoved: number; merged: number }

/** Magnitude near a frequency (max over ±half a semitone), averaged over a time span. */
function level(S: Spectrogram, f: number, t0: number, t1: number): number {
  const c = (f * S.size) / S.sampleRate
  const lo = Math.max(1, Math.floor(c * 0.98)), hi = Math.min(S.bins - 1, Math.ceil(c * 1.02))
  if (lo >= S.bins) return 0
  const a = clamp(Math.floor((t0 * S.sampleRate) / S.hop), 0, S.frames - 1)
  const b = clamp(Math.ceil((t1 * S.sampleRate) / S.hop), a + 1, S.frames)
  let s = 0
  for (let t = a; t < b; t++) {
    let m = 0
    for (let k = lo; k <= hi; k++) m = Math.max(m, S.data[t * S.bins + k])
    s += m
  }
  return s / (b - a)
}

/**
 * Post-processing for polyphonic detections:
 *  - merge fragments of one held note,
 *  - drop detections that are only an overtone of a louder simultaneous note,
 *  - attach level-based velocity and flags for notes worth checking.
 */
export function refinePolyphonic(raw: RawNote[], x: Float32Array, sr: number, stem: PitchedStemId, o: { ghost?: number; /** minimum level below the loudest note, dB */ range?: number; spectrum?: Spectrogram } = {}): { notes: Note[]; stats: RefineStats } {
  const stats = { harmonicsRemoved: 0, merged: 0 }
  const S = o.spectrum ?? stft(x, 4096, 512, sr)
  const byPitch = new Map<number, RawNote>()
  const merged: RawNote[] = []
  for (const n of [...raw].sort((a, b) => a.start - b.start)) {
    const p = byPitch.get(n.midi)
    if (p && n.start - p.end < 0.03 && n.onset < 0.3) { p.end = Math.max(p.end, n.end); stats.merged++; continue }
    if (p && p.end > n.start) p.end = n.start
    const c = { ...n }
    byPitch.set(n.midi, c)
    merged.push(c)
  }
  const OVERTONES = [12, 19, 24, 28, 31]
  const keep = merged.filter((n) => {
    for (const p of merged) {
      if (p.start > n.start + 0.06) break
      const iv = n.midi - p.midi
      if (!OVERTONES.includes(iv) || p.end < n.start + Math.min(0.08, (n.end - n.start) / 2)) continue
      // An overtone starts with its parent and has weaker evidence. A real octave has its own attack or energy.
      const together = Math.abs(p.start - n.start) < 0.06
      const ratio = n.amp / Math.max(p.amp, 1e-6)
      if (ratio < (o.ghost ?? 0.62) && n.onset < (together ? 0.75 : 0.5) * Math.max(p.onset, 0.4)) { stats.harmonicsRemoved++; return false }
    }
    return true
  })
  let peak = 1e-9
  const lv = keep.map((n) => {
    const v = level(S, midiToFreq(n.midi), n.start, Math.min(n.end, n.start + 0.25)) + 0.5 * level(S, midiToFreq(n.midi + 12), n.start, Math.min(n.end, n.start + 0.25))
    peak = Math.max(peak, v)
    return v
  })
  // Reference level: the loud end of the part, so one accent does not mute everything else.
  const loud = percentile(lv, 0.9) || peak
  const floor = loud * 10 ** (-(o.range ?? 30) / 20)
  const notes = keep.map((n, i): Note => {
    const conf = clamp(0.65 * n.amp + 0.35 * n.onset, 0, 1)
    return { id: uid(), stem, midi: n.midi, freq: midiToFreq(n.midi), cents: 0, start: n.start, end: n.end, velocity: levelToVelocity(lv[i] / peak), confidence: conf }
  }).filter((_, i) => lv[i] >= floor)
  return { notes, stats }
}

/** Reference implementation of the flags shown in the inspector. */
export function flagNotes(notes: Note[]): void {
  for (const n of notes) {
    const f: Note['flags'] = []
    if (n.confidence < 0.5) f.push('weak')
    if (n.end - n.start < 0.08) f.push('short')
    if (Math.abs(n.cents) > 35) f.push('detuned')
    const octave = notes.some((p) => p !== n && p.stem === n.stem && Math.abs(p.midi - n.midi) === 12 && p.confidence > n.confidence + 0.2 && Math.abs(p.start - n.start) < 0.05)
    if (octave) f.push('octave')
    if (f.length) n.flags = f
    else delete n.flags
  }
}

/** Copy the measured pitch contour from a monophonic track onto polyphonic notes it agrees with. */
export function attachContours(notes: Note[], t: PitchTrack): void {
  for (const n of notes) {
    const a = Math.round(n.start / t.dt), b = Math.min(t.midi.length, Math.round(n.end / t.dt))
    let ok = 0
    const cents: number[] = []
    for (let i = a; i < b; i++) {
      const d = t.midi[i] ? (t.midi[i] - n.midi) * 100 : NaN
      if (Math.abs(d) < 250) { ok++; cents.push(Math.round(d)) } else cents.push(cents.length ? cents[cents.length - 1] : 0)
    }
    if (b - a < 4 || ok / (b - a) < 0.7) continue
    n.contour = { dt: t.dt, cents }
    const s = [...cents].sort((p, q) => p - q)
    n.cents = clamp(s[s.length >> 1], -100, 100)
    n.freq = midiToFreq(n.midi + n.cents / 100)
  }
  markArticulations(notes)
}

/**
 * Lead line of a polyphonic part: dynamic programming over notes, rewarding salience and height and
 * penalising leaps and overlaps. Everything else is tagged as harmony.
 */
export function tagLead(notes: Note[]): void {
  const ns = [...notes].sort((a, b) => a.start - b.start)
  if (!ns.length) return
  const mean = ns.reduce((s, n) => s + n.midi, 0) / ns.length
  const w = ns.map((n) => {
    // How many notes start with this one: strummed or struck chords make poor melodies.
    const chord = ns.filter((p) => p !== n && Math.abs(p.start - n.start) < 0.04).length
    const top = !ns.some((p) => p.midi > n.midi && p.start < n.end - 0.05 && p.end > n.start + 0.05 && p.velocity > n.velocity - 25)
    return n.confidence + n.velocity / 127 + clamp((n.midi - mean) / 24, -0.5, 0.5) + (top ? 0.8 : 0) - 0.1 * chord
  })
  const best = w.slice(), prev = ns.map(() => -1)
  for (let i = 0; i < ns.length; i++) for (let j = i - 1; j >= 0 && j > i - 40; j--) {
    const ov = Math.min(ns[j].end, ns[i].end) - ns[i].start
    if (ns[i].start - ns[j].start < 0.05 || ov > 0.5 * (ns[i].end - ns[i].start)) continue
    const gap = ns[i].start - ns[j].end
    const c = best[j] + w[i] - (gap < 1 ? Math.max(0, Math.abs(ns[i].midi - ns[j].midi) - 7) * 0.08 : 0) - Math.max(0, ov) * 0.5
    if (c > best[i]) { best[i] = c; prev[i] = j }
  }
  for (const n of ns) n.voice = 'harmony'
  for (let i = best.indexOf(Math.max(...best)); i >= 0; i = prev[i]) ns[i].voice = 'lead'
}

/**
 * Separation leaks: the same note often appears faintly in two stems. Where a stem's note coincides
 * with the same pitch in another stem that is much louder at that pitch, keep only the louder one.
 */
export function removeBleed(notes: Note[], audio: Map<PitchedStemId, Float32Array>, sr: number, ratioDb = 12): { notes: Note[]; removed: number } {
  const k = 10 ** (ratioDb / 20)
  const sorted = notes.map((_, i) => i).sort((a, b) => notes[a].start - notes[b].start)
  const drop = new Set<number>()
  for (let a = 0; a < sorted.length; a++) for (let b = a + 1; b < sorted.length; b++) {
    const i = sorted[a], j = sorted[b]
    const p = notes[i], q = notes[j]
    if (q.start - p.start > 0.08) break
    if (p.stem === q.stem || p.midi !== q.midi) continue
    const f = midiToFreq(p.midi), t = q.start + 0.01
    const x = toneLevel(audio.get(p.stem)!, sr, f, t), y = toneLevel(audio.get(q.stem)!, sr, f, t)
    if (x > k * y) drop.add(j)
    else if (y > k * x) drop.add(i)
  }
  return { notes: notes.filter((_, i) => !drop.has(i)), removed: drop.size }
}

/** Windowed DFT magnitude around one frequency, starting at time t (no full spectrogram needed). */
function toneLevel(x: Float32Array, sr: number, f: number, t: number): number {
  const N = 4096, s = Math.round(t * sr)
  let best = 0
  for (const d of [0.985, 1, 1.015]) {
    const w = (2 * Math.PI * f * d) / sr
    let re = 0, im = 0
    for (let i = 0; i < N; i++) {
      const v = (x[s + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
      re += v * Math.cos(w * i); im -= v * Math.sin(w * i)
    }
    best = Math.max(best, Math.hypot(re, im))
  }
  return best
}

/**
 * A pitch tracker will follow residue nobody can hear. Drops notes whose loudest 50 ms is far below the
 * part's own loud passages (its 95th percentile level).
 */
export function dropInaudible(notes: Note[], x: Float32Array, sr: number, rangeDb = 35): Note[] {
  const w = Math.round(sr * 0.05), e: number[] = []
  for (let i = 0; i + w <= x.length; i += w) e.push(rms(x, i, i + w))
  const floor = percentile(e, 95) * 10 ** (-rangeDb / 20)
  return notes.filter((n) => {
    for (let i = Math.floor((n.start * sr) / w); i < e.length && i * w <= n.end * sr; i++) if (e[i] >= floor) return true
    return false
  })
}

export function rmsActivity(x: Float32Array, sr: number, refRms: number): number {
  const w = Math.round(sr * 0.5)
  let on = 0, n = 0
  for (let i = 0; i + w <= x.length; i += w) { n++; if (rms(x, i, i + w) > Math.max(refRms * 0.06, 0.0015)) on++ }
  return n ? on / n : 0
}

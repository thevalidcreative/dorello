import type { Articulation, Note, PitchedStemId } from '../types'
import { bisect, clamp, median, midiToFreq, rms, uid } from '../dsp/util'
import type { PitchTrack } from './pyin'
import type { OnsetCurve } from './onsets'

/** Turn a pitch track into notes: split on stable pitch changes and on fresh attacks. */
export function segmentNotes(track: PitchTrack, onsets: OnsetCurve, x: Float32Array, sr: number, stem: PitchedStemId, o: { minDur?: number; minVoiced?: number; /** how far a start may move back to its attack, s */ snap?: number } = {}): Note[] {
  const { midi, voiced, dt } = track
  const n = midi.length
  const tuning = trackTuning(track)
  const q = new Int16Array(n)
  // Hysteresis: a new semitone is only accepted 0.6 st away from the current one.
  let cur = 0
  for (let i = 0; i < n; i++) {
    if (!midi[i]) { cur = 0; continue }
    const m = midi[i] - tuning
    if (!cur || Math.abs(m - cur) > 0.6) cur = Math.round(m)
    q[i] = cur
  }
  // Absorb runs shorter than 50 ms into their neighbours (transitions, slides).
  const minRun = Math.round(0.05 / dt)
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n;) {
    let j = i
    while (j < n && q[j] === q[i]) j++
    if (q[i] && j - i < minRun) {
      const a = i > 0 ? q[i - 1] : 0, b = j < n ? q[j] : 0
      const fill = b && (!a || Math.abs(b - q[i]) <= Math.abs(a - q[i])) ? b : a
      if (fill) q.fill(fill, i, j)
    }
    i = j
  }
  const isOnset = new Uint8Array(n)
  for (const t of onsets.times) { const i = Math.round(t / dt); if (i >= 0 && i < n) isOnset[i] = 1 }
  const energy = (a: number, b: number) => rms(x, a * sr, b * sr)
  const cuts: [number, number][] = []
  const minLen = Math.round(0.06 / dt)
  for (let i = 0; i < n;) {
    if (!q[i]) { i++; continue }
    let j = i
    while (j < n && q[j] === q[i]) j++
    let s = i
    for (let k = i + minLen; k < j - minLen; k++) {
      // Re-attack of the same pitch: an onset with a real rise in level.
      if (isOnset[k] && energy(k * dt + 0.005, k * dt + 0.05) > 1.25 * energy(k * dt - 0.05, k * dt - 0.005)) { cuts.push([s, k]); s = k }
    }
    cuts.push([s, j])
    i = j
  }
  let peak = 1e-6
  for (const [a, b] of cuts) peak = Math.max(peak, energy(a * dt, Math.min(b * dt, a * dt + 0.2)))
  const out: Note[] = []
  for (const [a, b] of cuts) {
    const vs = Array.from(voiced.subarray(a, b)).sort((p, r) => p - r)
    const conf = vs.reduce((s, v) => s + v, 0) / vs.length
    let start = a * dt
    // Pitch needs a period or two to become measurable; move the start back to the attack that caused it.
    const oi = bisect(onsets.times, start + 0.04)
    const prevEnd = out.length ? out[out.length - 1].start + 0.05 : -1
    if (oi >= 0 && start - onsets.times[oi] < (o.snap ?? 0.07) && onsets.times[oi] > prevEnd) start = onsets.times[oi]
    const end = b * dt
    if (end - start < (o.minDur ?? 0.07) || conf < (o.minVoiced ?? 0.25)) continue
    const level = energy(start, Math.min(end, start + 0.2))
    const cents: number[] = []
    for (let k = a; k < b; k++) cents.push(midi[k] ? Math.round((midi[k] - q[a]) * 100) : cents.length ? cents[cents.length - 1] : 0)
    const mid = median(cents.slice(Math.floor(cents.length * 0.2), Math.max(1, Math.ceil(cents.length * 0.8))))
    if (out.length && out[out.length - 1].end > start) out[out.length - 1].end = start
    out.push({
      id: uid(), stem, midi: q[a], freq: midiToFreq(q[a] + mid / 100), cents: Math.round(mid), start, end,
      velocity: levelToVelocity(level / peak), confidence: conf, contour: { dt, cents },
    })
  }
  return out
}

export const levelToVelocity = (rel: number) => Math.round(clamp(127 + 20 * Math.log10(Math.max(rel, 1e-4)) * 2.6, 20, 127))

/** Global offset (in semitones) of a performance from A440, by circular mean of the fractional pitch. */
export function trackTuning(t: PitchTrack): number {
  let c = 0, s = 0
  for (let i = 0; i < t.midi.length; i++) if (t.midi[i]) {
    const a = 2 * Math.PI * (t.midi[i] % 1)
    c += Math.cos(a) * t.voiced[i]; s += Math.sin(a) * t.voiced[i]
  }
  return c || s ? Math.atan2(s, c) / (2 * Math.PI) : 0
}

/** Slides, bends and vibrato, measured from the pitch contour. */
export function markArticulations(notes: Note[]): void {
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i], c = n.contour
    if (!c || c.cents.length < 6) continue
    const a: Articulation[] = []
    const x = c.cents
    const body = x.slice(Math.min(4, x.length >> 2))
    // Vibrato: 4–8.5 Hz oscillation of at least ±15 cents over four or more half-cycles.
    if (body.length * c.dt > 0.3) {
      const w = Math.max(3, Math.round(0.25 / c.dt))
      const res = body.map((v, k) => {
        const s = body.slice(Math.max(0, k - (w >> 1)), k + (w >> 1) + 1)
        return v - s.reduce((p, r) => p + r, 0) / s.length
      })
      const cross: number[] = []
      for (let k = 1; k < res.length; k++) if (res[k - 1] < 0 !== res[k] < 0) cross.push(k)
      const amp = Math.sqrt(res.reduce((s, v) => s + v * v, 0) / res.length) * Math.SQRT2
      if (cross.length >= 4) {
        const half = cross.slice(1).map((v, k) => (v - cross[k]) * c.dt)
        const hz = 0.5 / median(half)
        const even = half.filter((h) => Math.abs(h - median(half)) < 0.35 * median(half)).length / half.length
        if (hz > 4 && hz < 8.5 && amp > 15 && amp < 120 && even > 0.6) a.push('vibrato')
      }
    }
    const prev = notes[i - 1]
    const head = x.slice(0, Math.max(3, Math.round(0.12 / c.dt)))
    const from = median(head.slice(0, 3))
    if (prev && n.start - prev.end < 0.04 && Math.abs(from) > 60 && Math.sign(from) === Math.sign(prev.midi - n.midi)) a.push('slide')
    else if (!a.length && x.length * c.dt > 0.15) {
      // Bend: the note moves by a quarter-tone or more and settles, without a new attack.
      const third = Math.max(2, Math.floor(body.length / 3))
      if (Math.abs(median(body.slice(-third)) - median(body.slice(0, third))) > 45) a.push('bend')
    }
    if (a.length) n.articulations = a
  }
}

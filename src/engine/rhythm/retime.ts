import type { RhythmResult } from '../types'

/** Trackers often lock on to half or double the felt tempo. Bars are kept; only the beats inside them change. */
export function retimeRhythm(r: RhythmResult, factor: 2 | 0.5): RhythmResult {
  if (r.beats.length < 2 || (factor === 0.5 && r.beatsPerBar % 2) || (factor === 2 && r.beatsPerBar > 6)) return r
  const beats = factor === 0.5
    ? r.beats.filter((b) => b.beat % 2 === 1).map((b) => ({ ...b, beat: (b.beat + 1) / 2 }))
    : r.beats.flatMap((b, i) => {
        const next = r.beats[i + 1]?.time ?? 2 * b.time - r.beats[i - 1].time
        return [{ ...b, beat: b.beat * 2 - 1 }, { time: (b.time + next) / 2, bar: b.bar, beat: b.beat * 2 }]
      })
  const order = ['quarter', 'eighth', 'sixteenth'] as const
  const at = order.indexOf(r.subdivision as (typeof order)[number])
  return { ...r, bpm: r.bpm * factor, beatsPerBar: r.beatsPerBar * factor, beats, subdivision: at < 0 ? r.subdivision : order[Math.max(0, Math.min(2, at + (factor === 2 ? -1 : 1)))] }
}

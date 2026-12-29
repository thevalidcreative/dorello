import type { Beat, DrumHit, Note, StemId } from '../types'
import { bisect } from '../dsp/util'

/** Standard MIDI File (format 1) writer with a tempo map that follows the detected beats. */
export const PPQ = 480
export interface MidiTrack { name: string; program?: number; notes?: Note[]; drums?: DrumHit[]; bends?: boolean }
export const PROGRAM: Record<StemId, number> = { drums: 0, bass: 33, vocals: 53, guitar: 27, piano: 0, other: 89 }
const CHANNEL: Record<StemId, number> = { drums: 9, bass: 0, vocals: 1, guitar: 2, piano: 3, other: 4 }

const vlq = (n: number) => { const b = [n & 127]; while ((n >>= 7) > 0) b.unshift((n & 127) | 128); return b }
const text = (type: number, s: string) => { const b = [...new TextEncoder().encode(s)]; return [0xff, type, ...vlq(b.length), ...b] }

/** Maps seconds to ticks so that beats land on quarter notes and bar 1 starts on a downbeat. */
export function tickMap(beats: Beat[], beatsPerBar: number, bpm: number) {
  if (beats.length < 2) {
    const spb = 60 / (bpm || 120)
    return { ticks: (t: number) => Math.round((Math.max(0, t) / spb) * PPQ), tempos: [{ tick: 0, us: Math.round(spb * 1e6) }], firstBar: 0 }
  }
  const t = beats.map((b) => b.time)
  const first = t[1] - t[0]
  let lead = Math.round(t[0] / first)
  // Pad so the first beat keeps its place in the bar.
  while ((lead - (beats[0].beat - 1)) % beatsPerBar !== 0) lead++
  if (lead === 0 && t[0] > 0.001) lead = beatsPerBar
  const last = t[t.length - 1] - t[t.length - 2]
  const ticks = (s: number) => {
    if (s <= t[0]) return Math.max(0, Math.round((s / (t[0] || 1)) * lead * PPQ))
    const i = Math.min(bisect(t, s), t.length - 1)
    const len = i < t.length - 1 ? t[i + 1] - t[i] : last
    return Math.round((lead + i + (s - t[i]) / len) * PPQ)
  }
  const tempos: { tick: number; us: number }[] = []
  if (lead) tempos.push({ tick: 0, us: Math.round((t[0] / lead) * 1e6) })
  t.forEach((_, i) => {
    const us = Math.round((i < t.length - 1 ? t[i + 1] - t[i] : last) * 1e6)
    if (tempos.at(-1)?.us !== us) tempos.push({ tick: (lead + i) * PPQ, us })
  })
  return { ticks, tempos, firstBar: lead }
}

export function writeMidi(tracks: (MidiTrack & { stem: StemId })[], o: { title: string; beats: Beat[]; beatsPerBar: number; beatUnit: number; bpm: number }): Uint8Array {
  const map = tickMap(o.beats, o.beatsPerBar, o.bpm)
  const chunk = (events: { tick: number; order: number; bytes: number[] }[]) => {
    events.sort((a, b) => a.tick - b.tick || a.order - b.order)
    const body: number[] = []
    let last = 0
    for (const e of events) { for (const b of vlq(e.tick - last)) body.push(b); for (const b of e.bytes) body.push(b); last = e.tick }
    body.push(0, 0xff, 0x2f, 0)
    const n = body.length
    return [0x4d, 0x54, 0x72, 0x6b, (n >> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...body]
  }
  const conductor = [
    { tick: 0, order: 0, bytes: text(3, o.title) },
    { tick: 0, order: 0, bytes: [0xff, 0x58, 4, o.beatsPerBar, Math.log2(o.beatUnit), 24, 8] },
    ...map.tempos.map((t) => ({ tick: t.tick, order: 0, bytes: [0xff, 0x51, 3, (t.us >> 16) & 255, (t.us >> 8) & 255, t.us & 255] })),
  ]
  const parts = [chunk(conductor)]
  for (const tr of tracks) {
    const ch = CHANNEL[tr.stem]
    const ev: { tick: number; order: number; bytes: number[] }[] = [{ tick: 0, order: 0, bytes: text(3, tr.name) }]
    if (tr.stem !== 'drums') ev.push({ tick: 0, order: 0, bytes: [0xc0 | ch, tr.program ?? PROGRAM[tr.stem]] })
    for (const n of tr.notes ?? []) {
      const a = map.ticks(n.start), b = Math.max(a + 1, map.ticks(n.end))
      ev.push({ tick: a, order: 2, bytes: [0x90 | ch, n.midi, Math.max(1, Math.min(127, n.velocity))] }, { tick: b, order: 1, bytes: [0x80 | ch, n.midi, 0] })
      if (tr.bends && n.contour) {
        let prev = 8192
        const every = Math.max(1, Math.round(0.02 / n.contour.dt))
        for (let i = 0; i < n.contour.cents.length; i += every) {
          const t = map.ticks(n.start + i * n.contour.dt)
          if (t >= b) break
          const v = Math.round(8192 + Math.max(-1, Math.min(0.9998, n.contour.cents[i] / 200)) * 8192)
          if (Math.abs(v - prev) > 60) { ev.push({ tick: t, order: 1.5, bytes: [0xe0 | ch, v & 127, v >> 7] }); prev = v }
        }
        if (prev !== 8192) ev.push({ tick: b, order: 1.2, bytes: [0xe0 | ch, 0, 64] })
      }
    }
    for (const d of tr.drums ?? []) {
      const a = map.ticks(d.time)
      ev.push({ tick: a, order: 2, bytes: [0x99, d.gm, Math.max(1, Math.min(127, d.velocity))] }, { tick: a + 60, order: 1, bytes: [0x89, d.gm, 0] })
    }
    parts.push(chunk(ev))
  }
  return Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, parts.length, PPQ >> 8, PPQ & 255, ...parts.flat()])
}

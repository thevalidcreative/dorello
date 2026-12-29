import type { Beat, Chord, KeyInfo, Note } from '../types'
import type { PcmStereo } from '../separation/demucs'
import { bisect } from '../dsp/util'
import { noteName, scaleDegree, solfege, type SolfegeSettings } from '../theory/solfege'
import { chordName } from '../theory/chords'

export function wavFile(p: PcmStereo, rate: number): Blob {
  // Stems carry headroom; bring them back to their true level, limiting only what would clip.
  const n = p.l.length
  const out = new Int16Array(n * 2)
  const g = p.gain
  for (let i = 0; i < n; i++) {
    const a = p.l[i] * g, b = p.r[i] * g
    out[2 * i] = a > 32767 ? 32767 : a < -32768 ? -32768 : a
    out[2 * i + 1] = b > 32767 ? 32767 : b < -32768 ? -32768 : b
  }
  const h = new DataView(new ArrayBuffer(44))
  const s = (o: number, t: string) => { for (let i = 0; i < 4; i++) h.setUint8(o + i, t.charCodeAt(i)) }
  s(0, 'RIFF'); h.setUint32(4, 36 + n * 4, true); s(8, 'WAVE'); s(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 2, true)
  h.setUint32(24, rate, true); h.setUint32(28, rate * 4, true); h.setUint16(32, 4, true); h.setUint16(34, 16, true); s(36, 'data'); h.setUint32(40, n * 4, true)
  return new Blob([h.buffer as ArrayBuffer, out], { type: 'audio/wav' })
}

/** bar.beat position, e.g. "5.3.50" = bar 5, beat 3, halfway to the next beat. */
export function barPosition(t: number, beats: Beat[]): string {
  if (beats.length < 2) return ''
  const i = Math.max(0, bisect(beats.map((b) => b.time), t + 0.004))
  const b = beats[i], next = beats[i + 1]?.time ?? b.time + (b.time - beats[i - 1].time)
  const f = Math.max(0, Math.min(99, Math.round(((t - b.time) / (next - b.time)) * 100)))
  // A hair early is still on the beat.
  if (f >= 95 && beats[i + 1]) return `${beats[i + 1].bar}.${beats[i + 1].beat}.00`
  return `${b.bar}.${b.beat}.${String(f).padStart(2, '0')}`
}

export interface NoteRow { instrument: string; note: string; solfege: string; degree: string; midi: number; frequency: number; start: number; end: number; duration: number; position: string; velocity: number; confidence: number; articulations: string; edited: boolean }
export function noteRows(notes: Note[], keyAt: (t: number) => KeyInfo, s: SolfegeSettings, beats: Beat[], name: (n: Note) => string): NoteRow[] {
  const next = new Map<string, Note>()
  const dir = new Map<string, number>()
  for (let i = notes.length - 1; i >= 0; i--) { const n = notes[i], q = next.get(n.stem); dir.set(n.id, q ? Math.sign(q.midi - n.midi) : 0); next.set(n.stem, n) }
  return notes.map((n) => {
    const k = keyAt(n.start)
    return {
      instrument: name(n), note: noteName(n.midi, k), solfege: solfege(n.midi, k, s, dir.get(n.id)), degree: scaleDegree(n.midi, k), midi: n.midi, frequency: +n.freq.toFixed(2),
      start: +n.start.toFixed(3), end: +n.end.toFixed(3), duration: +(n.end - n.start).toFixed(3), position: barPosition(n.start, beats), velocity: n.velocity, confidence: +n.confidence.toFixed(3),
      articulations: (n.articulations ?? []).join(' '), edited: !!n.edited,
    }
  })
}
const cell = (v: unknown) => { let s = String(v); if (/^[=+@]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
export function toCsv(rows: object[]): string {
  if (!rows.length) return ''
  const cols = Object.keys(rows[0])
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell((r as Record<string, unknown>)[c])).join(','))].join('\r\n') + '\r\n'
}
export const chordRows = (chords: Chord[], keyAt: (t: number) => KeyInfo, beats: Beat[]) =>
  chords.map((c) => ({ start: +c.start.toFixed(3), end: +c.end.toFixed(3), position: barPosition(c.start, beats), chord: chordName(c, keyAt(c.start)), confidence: +c.confidence.toFixed(3) }))

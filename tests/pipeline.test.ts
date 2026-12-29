import { describe, expect, it } from 'vitest'
import { analyse } from '../src/engine/pipeline'
import { scoreNotes } from '../src/engine/eval/metrics'
import type { ModelId } from '../src/engine/models/registry'
import type { StemId } from '../src/engine/types'
import { nodeInfer } from '../scripts/node-infer'
import { clicks, render, type TNote } from './synth'

const FILE: Partial<Record<ModelId, string>> = { pitch: 'basic_pitch', drums: 'oaf_drums', beat: 'beat_this_small0', tagger: 'yamnet' }
const loaded = new Map<ModelId, ReturnType<typeof nodeInfer>>()
const model = (id: ModelId) => { if (!loaded.has(id)) loaded.set(id, nodeInfer(`public/models/${FILE[id]}.onnx`, 2)); return loaded.get(id)! }
const run = (stems: Partial<Record<StemId, Float32Array>>, x: { separated?: boolean; model?: typeof model; signal?: AbortSignal; whole?: boolean } = {}) => {
  const list = Object.values(stems), mix = new Float32Array(list[0].length)
  for (const s of list) for (let i = 0; i < mix.length; i++) mix[i] += s[i]
  return analyse({ sampleRate: 22050, mix, separated: x.separated ?? false, whole: x.whole, stem: (id) => (x.whole ? (id === 'piano' || id === 'drums' ? mix : null) : stems[id] ?? null) }, { model: x.model ?? model, progress: () => {}, signal: x.signal } as Parameters<typeof analyse>[1])
}
// C F G C, two bars each way: known chords, key and bass.
const roots = [60, 65, 67, 60, 57, 65, 67, 60], bar = 2
const chordNotes: TNote[] = roots.flatMap((r, i) => [r, r + (r === 57 ? 3 : 4), r + 7].flatMap((midi) => [0, 1].map((h) => ({ midi, start: 0.5 + i * bar + h, end: 0.5 + i * bar + h + 0.9, vel: 0.12 }))))
const bass: TNote[] = roots.flatMap((r, i) => [0, 1, 2, 3].map((q) => ({ midi: r - 24, start: 0.5 + i * bar + q * 0.5, end: 0.5 + i * bar + q * 0.5 + 0.44, vel: 0.3 })))
const D = 17.5

describe('full pipeline on synthetic audio', () => {
  it('transcribes piano chords and bass, and reads key, chords and tempo', async () => {
    const a = await run({ bass: render(bass, D, 22050), piano: render(chordNotes, D, 22050), drums: clicks(Array.from({ length: 32 }, (_, i) => 0.5 + i * 0.5), D, 22050) })
    const b = scoreNotes(bass, a.notes.filter((n) => n.stem === 'bass')), p = scoreNotes(chordNotes, a.notes.filter((n) => n.stem === 'piano'))
    expect(b.f1).toBeGreaterThan(0.95); expect(p.f1).toBeGreaterThan(0.85)
    expect(a.key.best).toMatchObject({ tonic: 0, mode: 'major' })
    const at = (t: number) => a.chords.find((c) => t >= c.start && t < c.end)
    expect(roots.filter((r, i) => at(0.5 + i * bar + 1)?.root === r % 12).length).toBeGreaterThanOrEqual(7)
    expect([60, 120].some((x) => Math.abs(a.rhythm.bpm - x) < 2)).toBe(true)
    for (const n of a.notes) { expect(n.confidence).toBeGreaterThan(0); expect(n.confidence).toBeLessThanOrEqual(1); expect(n.end).toBeGreaterThan(n.start) }
  })
  it('reads a whole song without separating it', async () => {
    const a = await run({ bass: render(bass, D, 22050), piano: render(chordNotes, D, 22050) }, { whole: true })
    expect(new Set(a.notes.map((n) => n.stem))).toEqual(new Set(['piano']))
    expect(scoreNotes([...bass, ...chordNotes], a.notes).f1).toBeGreaterThan(0.7)
    expect(a.key.best).toMatchObject({ tonic: 0, mode: 'major' })
    expect(roots.filter((r, i) => a.chords.find((c) => 0.5 + i * bar + 1 >= c.start && 0.5 + i * bar + 1 < c.end)?.root === r % 12).length).toBeGreaterThanOrEqual(7)
  })
  it('does not invent notes in silence or noise', async () => {
    await expect(run({ piano: new Float32Array(22050 * 8) })).rejects.toThrow(/silent/)
    const n = await run({ other: render([], 8, 22050, { noise: 0.1 }) }); expect(n.notes.length).toBeLessThanOrEqual(2)
  })
  it('falls back to signal analysis when the beat model fails', async () => {
    const a = await run({ bass: render(bass, D, 22050) }, { model: (id) => (id === 'beat' ? Promise.reject(new Error('no model')) : model(id)) })
    expect(a.rhythm.source).toBe('dsp'); expect(a.warnings.length).toBeGreaterThan(0); expect(a.notes.length).toBeGreaterThan(20)
  })
})

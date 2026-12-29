import { describe, expect, it } from 'vitest'
import { FFT, stft } from '../src/engine/dsp/fft'
import { resample } from '../src/engine/dsp/resample'
import { midiToFreq } from '../src/engine/dsp/util'
import { DEMUCS_SEGMENT, DEMUCS_STEMS, pcmToMono, separate } from '../src/engine/separation/demucs'
import type { Infer } from '../src/engine/models/infer'
import { pyin } from '../src/engine/transcription/pyin'
import { detectOnsets } from '../src/engine/transcription/onsets'
import { markArticulations, segmentNotes } from '../src/engine/transcription/mono'
import { dropInaudible } from '../src/engine/transcription/refine'
import { calibrate } from '../src/engine/transcription/calibrate'
import { scoreNotes } from '../src/engine/eval/metrics'
import { findSections, type BarFeatures } from '../src/engine/analysis/sections'
import { analyseDrums } from '../src/engine/drums/drums'
import { buildRhythm, dspBeats } from '../src/engine/rhythm/beatThis'
import { retimeRhythm } from '../src/engine/rhythm/retime'
import type { DrumHit, Note } from '../src/engine/types'
import { clicks, render } from './synth'

const sine = (f: number, dur: number, sr: number) => Float32Array.from({ length: Math.round(dur * sr) }, (_, i) => Math.sin((2 * Math.PI * f * i) / sr))
const peakHz = (x: Float32Array, sr: number) => { const S = stft(x, 8192, 8192, sr); let b = 0; const o = S.bins * Math.floor(S.frames / 2); for (let i = 1; i < S.bins; i++) if (S.data[o + i] > S.data[o + b]) b = i; return (b * sr) / 8192 }

describe('signal processing', () => {
  it('FFT matches a direct transform', () => {
    const n = 64, re = new Float32Array(n).map((_, i) => Math.sin(i * 0.7) + (i % 5) * 0.2), im = new Float32Array(n), src = re.slice()
    const f = new FFT(n) as unknown as { transform?: (r: Float32Array, i: Float32Array) => void; run?: (r: Float32Array, i: Float32Array) => void }
    const go = f.transform ?? f.run
    expect(go).toBeTypeOf('function'); go!.call(f, re, im)
    for (const k of [0, 3, 17, 32]) { let a = 0, b = 0; for (let i = 0; i < n; i++) { a += src[i] * Math.cos((2 * Math.PI * k * i) / n); b -= src[i] * Math.sin((2 * Math.PI * k * i) / n) } expect(re[k]).toBeCloseTo(a, 3); expect(im[k]).toBeCloseTo(b, 3) }
  })
  it('resampling keeps pitch and removes aliases', () => {
    const y = resample(sine(1000, 1, 44100), 44100, 16000)
    expect(y.length).toBeCloseTo(16000, -1); expect(Math.abs(peakHz(y, 16000) - 1000)).toBeLessThan(3)
    const z = resample(sine(12000, 1, 44100), 44100, 16000).slice(500, -500); expect(Math.max(...z.map(Math.abs))).toBeLessThan(0.02)
  })
})

describe('separation chunking', () => {
  const fake: Infer = { inputs: ['x'], outputs: ['y'], release: async () => {}, async run(f) { const x = f.x.data, N = DEMUCS_SEGMENT, y = new Float32Array(12 * N); for (let s = 0; s < 6; s++) for (let i = 0; i < 2 * N; i++) y[s * 2 * N + i] = x[i] * (s + 1) / 21; return { y: { data: y, dims: [1, 6, 2, N] } } } }
  it('rebuilds the signal without seams at any length', async () => {
    for (const n of [50000, DEMUCS_SEGMENT, Math.round(DEMUCS_SEGMENT * 2.4)]) {
      const l = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin(i * 0.031)), r = l.map((v) => -v * 0.5)
      const seen: number[] = [], st = await separate(l, r, fake, { onProgress: (p) => seen.push(p) })
      let err = 0
      for (let i = 0; i < n; i += 13) { let a = 0, b = 0; for (const s of DEMUCS_STEMS) { a += (st[s].l[i] * st[s].gain) / 32767; b += (st[s].r[i] * st[s].gain) / 32767 } err = Math.max(err, Math.abs(a - l[i]), Math.abs(b - r[i])) }
      expect(err).toBeLessThan(0.001); expect(seen.at(-1)).toBeCloseTo(1); expect(pcmToMono(st.bass)).toHaveLength(n)
    }
  })
})

describe('monophonic transcription', () => {
  it('drops notes tracked in inaudible residue but keeps quiet playing', () => {
    const sr = 22050, x = render([{ midi: 57, start: 0, end: 1 }, { midi: 60, start: 2, end: 3 }, { midi: 62, start: 4, end: 5 }], 6, sr)
    const fade = (a: number, b: number, g: number) => { for (let i = a * sr; i < b * sr; i++) x[i] *= g }
    fade(1.9, 3.5, 0.0005); fade(3.9, 5.5, 0.05)
    const note = (midi: number, start: number) => ({ id: String(midi), stem: 'vocals', midi, freq: 0, cents: 0, start, end: start + 0.9, velocity: 60, confidence: 0.8 }) as Note
    expect(dropInaudible([note(57, 0), note(60, 2), note(62, 4)], x, sr).map((n) => n.midi)).toEqual([57, 62])
  })
  const run = (x: Float32Array, sr: number, lo = 28, hi = 80) => segmentNotes(pyin(x, sr, { lo, hi }), detectOnsets(x, sr), x, sr, 'bass')
  const sr = 11025
  it('gets pitch, octave and timing of a bass line right', () => {
    const line = [28, 40, 35, 33, 45, 43, 31, 36].map((midi, i) => ({ midi, start: 0.3 + i * 0.5, end: 0.3 + i * 0.5 + 0.42 }))
    const s = scoreNotes(line, run(render(line, 4.6, sr, { harmonics: 10, noise: 0.002 }), sr))
    expect(s.f1).toBe(1); expect(s.onsetErrorMs).toBeLessThan(25)
  })
  it('survives a weak fundamental', () => {
    const n = { midi: 33, start: 0.2, end: 1.2 }, f = midiToFreq(33)
    const x = Float32Array.from({ length: sr * 1.5 }, (_, i) => { const t = i / sr; return t < 0.2 || t > 1.2 ? 0 : 0.05 * Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t) + 0.25 * Math.sin(6 * Math.PI * f * t) + 0.15 * Math.sin(8 * Math.PI * f * t) })
    const r = run(x, sr); expect(r.map((q) => q.midi)).toEqual([n.midi])
  })
  it('splits repeated notes', () => {
    const line = [0, 1, 2, 3].map((i) => ({ midi: 40, start: 0.2 + i * 0.4, end: 0.55 + i * 0.4 }))
    expect(run(render(line, 2, sr, { decay: 4 }), sr)).toHaveLength(4)
  })
  it('hears vibrato as one note', () => {
    const n = run(render([{ midi: 64, start: 0.2, end: 2 }], 2.3, 22050, { bend: (_, t) => 0.35 * Math.sin(2 * Math.PI * 5.5 * t), decay: 0.3 }), 22050, 40, 88)
    markArticulations(n); expect(n).toHaveLength(1); expect(n[0].midi).toBe(64); expect(n[0].articulations).toContain('vibrato')
  })
  it('reports nothing for noise or silence', () => {
    expect(run(render([], 2, sr, { noise: 0.2 }), sr).filter((n) => n.confidence > 0.5)).toHaveLength(0)
    expect(run(new Float32Array(sr * 2), sr)).toHaveLength(0)
  })
  it('keeps stated confidence between zero and one and in order', () => {
    const mk = (confidence: number, stem: Note['stem']) => ({ confidence, stem }) as Note
    for (const stem of ['bass', 'vocals', 'guitar', 'piano', 'other'] as const) { const ns = [0, 0.3, 0.6, 1].map((c) => mk(c, stem)); calibrate(ns, true); ns.forEach((n, i) => { expect(n.confidence).toBeGreaterThan(0); expect(n.confidence).toBeLessThan(1); if (i) expect(n.confidence).toBeGreaterThan(ns[i - 1].confidence) }) }
  })
})

describe('rhythm, drums and form', () => {
  it('finds onsets within 15 ms', () => {
    const t = [0.5, 0.9, 1.45, 2.2], o = detectOnsets(clicks(t, 3, 22050), 22050)
    expect(o.times).toHaveLength(4); o.times.forEach((x, i) => expect(Math.abs(x - t[i])).toBeLessThan(0.015))
  })
  it('estimates tempo without a model', () => {
    const o = detectOnsets(clicks(Array.from({ length: 40 }, (_, i) => 0.3 + i * 0.6), 25, 22050), 22050)
    const { bpm } = dspBeats(o.strength, o.dt); expect([50, 100, 200].some((b) => Math.abs(bpm - b) < b * 0.02)).toBe(true)
  })
  const beats = Array.from({ length: 64 }, (_, i) => 0.5 + i * 0.5)
  const rhythm = buildRhythm(beats, beats.map((_, i) => (i % 4 ? -3 : 4)), [], 33, 'model')
  it('numbers bars from downbeats', () => { expect(rhythm.bpm).toBeCloseTo(120, 0); expect(rhythm.beatsPerBar).toBe(4); expect(rhythm.downbeats).toHaveLength(16); expect(rhythm.beats[5]).toMatchObject({ bar: 2, beat: 2 }) })
  it('reads the beat at half or double time without moving the bars', () => {
    const h = retimeRhythm(rhythm, 0.5); expect(h.bpm).toBeCloseTo(60, 0); expect(h.beatsPerBar).toBe(2); expect(h.downbeats).toEqual(rhythm.downbeats); expect(h.beats[1]).toMatchObject({ bar: 1, beat: 2, time: 1.5 })
    const back = retimeRhythm(h, 2); expect(back.beatsPerBar).toBe(4); expect(back.beats.slice(0, 60).map((b) => [b.bar, b.beat])).toEqual(rhythm.beats.slice(0, 60).map((b) => [b.bar, b.beat]))
    expect(retimeRhythm({ ...rhythm, beatsPerBar: 3 }, 0.5).beatsPerBar).toBe(3)
  })
  it('counts three in a waltz', () => { expect(buildRhythm(beats, beats.map((_, i) => (i % 3 ? -3 : 4)), [], 33, 'model').beatsPerBar).toBe(3) })
  it('recognises a repeated groove and its fill', () => {
    const hits: DrumHit[] = []; let id = 0
    const add = (time: number, cls: DrumHit['cls']) => hits.push({ id: `${id++}`, time, cls, gm: 36, velocity: 100, confidence: 1 })
    for (let b = 0; b < 16; b++) { const t = 0.5 + b * 2; add(t, 'kick'); add(t + 0.5, 'snare'); add(t + 1, 'kick'); add(t + 1.5, 'snare'); for (let e = 0; e < 8; e++) add(t + e * 0.25, 'hihat'); if (b === 7) for (let s = 0; s < 4; s++) add(t + 1.5 + s * 0.125, 'tom') }
    const d = analyseDrums(hits, rhythm)
    expect(d.patterns[0].bars).toHaveLength(15); expect(d.fills.map((f) => f.bar)).toEqual([7])
  })
  it('groups repeated sections and only names verse and chorus when someone sings', () => {
    const bar = (i: number, k: number, vocals: number): BarFeatures => ({ start: i * 2, end: i * 2 + 2, chroma: Array.from({ length: 12 }, (_, p) => ((p + k * 5) % 12 < 3 ? 1 : 0.05)), timbre: Array.from({ length: 8 }, (_, p) => (p === k ? 1 : 0)), level: -9, vocals, density: k ? 0.9 : 0.4 })
    const form = (v: number) => findSections([0, 1, 0, 1].flatMap((k, s) => Array.from({ length: 8 }, (_, i) => bar(s * 8 + i, k, v))))
    const s = form(1); expect(s.map((x) => x.group)).toEqual([s[0].group, s[1].group, s[0].group, s[1].group]); expect(new Set(s.map((x) => x.label))).toEqual(new Set(['Verse', 'Chorus']))
    expect(form(0).map((x) => x.label)).toEqual(['Part A', 'Part B', 'Part A', 'Part B'])
  })
})

describe('metrics', () => {
  it('scores hand-checked cases', () => {
    const ref = [{ midi: 60, start: 0, end: 1 }, { midi: 62, start: 1, end: 2 }, { midi: 64, start: 2, end: 3 }]
    expect(scoreNotes(ref, ref)).toMatchObject({ precision: 1, recall: 1, f1: 1, f1Offset: 1 })
    const s = scoreNotes(ref, [{ midi: 60, start: 0.03, end: 1 }, { midi: 74, start: 1, end: 2 }, { midi: 64, start: 2.2, end: 3 }, { midi: 60, start: 0.04, end: 1 }])
    expect(s.precision).toBeCloseTo(0.25); expect(s.recall).toBeCloseTo(1 / 3); expect(s.octaveErrors).toBe(1); expect(s.onsetErrorMs).toBeCloseTo(30)
    expect(scoreNotes(ref, []).f1).toBe(0)
  })
})

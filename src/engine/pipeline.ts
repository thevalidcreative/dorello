import type { Analysis, Note, PitchedStemId, StemId, StemInfo } from './types'
import { FLOOR, calibrate, soundsSung } from './transcription/calibrate'
import { STEMS } from './types'
import type { Infer } from './models/infer'
import type { ModelId } from './models/registry'
import { resample } from './dsp/resample'
import { bisect, percentile, rms, toDb } from './dsp/util'
import { BP_SR, basicPitchPosteriors, decodeNotes, type DecodeOptions, type Posteriors } from './transcription/basicPitch'
import { pyin } from './transcription/pyin'
import { detectOnsets } from './transcription/onsets'
import { markArticulations, segmentNotes, trackTuning } from './transcription/mono'
import { attachContours, dropInaudible, flagNotes, refinePolyphonic, removeBleed, rmsActivity, tagLead } from './transcription/refine'
import { fuseMono } from './transcription/fuse'
import { buildRhythm, dspBeats, trackBeats } from './rhythm/beatThis'
import { addCymbals, analyseDrums, transcribeDrums } from './drums/drums'
import { beatChroma, detectChords } from './analysis/harmony'
import { findSections } from './analysis/sections'
import { barFeatures } from './analysis/features'
import { classifyInstruments, YAMNET_SR } from './analysis/instruments'
import { keyRegions, matchScales, scoreKeys } from './theory/key'

export type StageId = 'separate' | 'rhythm' | 'drums' | 'bass' | 'vocals' | 'guitar' | 'piano' | 'other' | 'classify' | 'harmony' | 'structure'
export interface PipelineInput {
  sampleRate: number
  mix: Float32Array
  /** Mono view of a stem, produced on demand so only one is held in memory at a time. */
  stem(id: StemId): Float32Array | null
  separated: boolean
  /** The "piano" and "drums" inputs are the whole recording, not single instruments. */
  whole?: boolean
  sensitivity?: Sensitivity
}
export interface PipelineHooks {
  model(id: ModelId): Promise<Infer>
  /** Called when a model is no longer needed so its memory can be reclaimed. */
  done?(id: ModelId): Promise<void> | void
  progress(stage: StageId, fraction: number): void
}

export type Sensitivity = 'strict' | 'balanced' | 'sensitive'
/** Values for "balanced" were chosen on six development songs and checked on held-out ones. */
export const DECODE: Record<PitchedStemId, DecodeOptions & { ghost: number }> = {
  bass: { onset: 0.5, frame: 0.3, minFrames: 6, lo: 23, hi: 67, ghost: 0.8 },
  vocals: { onset: 0.5, frame: 0.3, minFrames: 8, lo: 36, hi: 88, ghost: 0.7 },
  guitar: { onset: 0.6, frame: 0.4, minFrames: 6, lo: 38, hi: 92, ghost: 0.7, melodia: false },
  piano: { onset: 0.6, frame: 0.3, minFrames: 6, lo: 21, hi: 108, ghost: 0.7, melodia: false },
  other: { onset: 0.7, frame: 0.4, minFrames: 11, lo: 24, hi: 100, ghost: 0.7, melodia: true },
}
function decodeOptions(id: PitchedStemId, s: Sensitivity): DecodeOptions & { ghost: number } {
  const o = DECODE[id]
  if (s === 'strict') return { ...o, onset: o.onset + 0.1, frame: o.frame + 0.05, minFrames: o.minFrames + 2 }
  // "Sensitive" also reports sustained tones with no clear attack.
  if (s === 'sensitive') return { ...o, onset: o.onset - 0.15, frame: o.frame - 0.08, melodia: true }
  return o
}
const MONO_SR = 11025
const PITCHED: PitchedStemId[] = ['bass', 'vocals', 'guitar', 'piano', 'other']

export async function analyse(input: PipelineInput, hooks: PipelineHooks): Promise<Analysis> {
  const { sampleRate: sr, mix } = input
  const duration = mix.length / sr
  const warnings: string[] = []
  const mixRms = rms(mix)
  if (mixRms < 1e-4) throw new Error('This file is silent, so there is nothing to transcribe.')

  // --- Rhythm -----------------------------------------------------------------------------------
  hooks.progress('rhythm', 0)
  const mix22 = resample(mix, sr, BP_SR)
  const mixOnsets = detectOnsets(mix22, BP_SR, { size: 1024, hop: 220 })
  let beatTimes: number[] = [], downLogits: number[] = [], source: 'model' | 'dsp' = 'model'
  try {
    const m = await hooks.model('beat')
    const b = await trackBeats(mix22, m, (f) => hooks.progress('rhythm', f * 0.95))
    beatTimes = b.beats; downLogits = b.downLogits
  } catch (e) {
    if (isAbort(e)) throw e
    warnings.push(`The beat model could not run (${msg(e)}). Beats come from a simpler onset-based tracker and bar lines are not reliable.`)
  }
  await hooks.done?.('beat')
  if (beatTimes.length < 4) {
    const d = dspBeats(mixOnsets.strength, mixOnsets.dt)
    if (d.beats.length > beatTimes.length) { beatTimes = d.beats; downLogits = d.beats.map((_, i) => (i % 4 ? -4 : 0)); source = 'dsp' }
  }
  let rhythm = buildRhythm(beatTimes, downLogits, mixOnsets.times, duration, source)
  if (beatTimes.length < 4) warnings.push('No steady beat was found. Bar and beat positions are left empty.')
  hooks.progress('rhythm', 1)

  // --- Stems --------------------------------------------------------------------------------------
  const infos: StemInfo[] = []
  let notes: Note[] = []
  const audio22 = new Map<PitchedStemId, Float32Array>()
  let drums: Analysis['drums'] = []
  const posts: Posteriors[] = []
  const activity: Partial<Record<StemId, Float32Array>> = {}
  const tunings: { cents: number; w: number }[] = []
  let vocalsActive: (t: number) => number = () => 0

  for (const id of STEMS) {
    const x = input.stem(id)
    if (!x) continue
    const level = rms(x)
    let peak = 0
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
    const active = rmsActivity(x, sr, mixRms)
    // Loudest passages 30 dB below the mix: leakage, not an instrument.
    const loud = loudness(x, sr)
    const silent = toDb(loud) < toDb(mixRms) - 30 || active < 0.02
    const info: StemInfo = { id, rms: toDb(level), peak, activity: active, instruments: [], silent }
    infos.push(info)
    if (silent) { if (id !== 'drums') hooks.progress(id, 1); else hooks.progress('drums', 1); continue }

    if (id === 'drums') {
      hooks.progress('drums', 0)
      const m = await hooks.model('drums')
      const x44 = sr === 44100 ? x : resample(x, sr, 44100)
      drums = addCymbals(await transcribeDrums(x44, m, (f) => hooks.progress('drums', f * 0.9)), x44)
      await hooks.done?.('drums')
    } else {
      hooks.progress(id, 0)
      const x22 = resample(x, sr, BP_SR)
      const bp = await hooks.model('pitch')
      const mono = id === 'bass' || id === 'vocals'
      const post = await basicPitchPosteriors(x22, bp, (f) => hooks.progress(id, f * (mono ? 0.5 : 0.6)))
      const raw = decodeNotes(post, decodeOptions(id, input.sensitivity ?? 'balanced'))
      audio22.set(id, x22)
      const range = id === 'bass' ? { lo: 23, hi: 67 } : id === 'vocals' ? { lo: 38, hi: 86 } : { lo: 40, hi: 90 }
      const xm = resample(x22, BP_SR, id === 'bass' ? MONO_SR : BP_SR)
      const msr = id === 'bass' ? MONO_SR : BP_SR
      let found: Note[]
      if (mono) {
        const track = pyin(xm, msr, { ...range, onProgress: (f) => hooks.progress(id, 0.5 + f * 0.45) })
        const on = detectOnsets(x22, BP_SR, { size: id === 'bass' ? 2048 : 1024, hop: 220, fmin: id === 'bass' ? 30 : 80, fmax: id === 'bass' ? 3000 : 8000 })
        const seg = segmentNotes(track, on, xm, msr, id, { snap: id === 'bass' ? 0.13 : 0.07 })
        found = dropInaudible(fuseMono(seg, raw, x22, BP_SR, id, on.times, id === 'bass' ? 55 : 88), x22, BP_SR)
        markArticulations(found)
        tunings.push({ cents: trackTuning(track) * 100, w: level })
      } else {
        found = refinePolyphonic(raw, x22, BP_SR, id, { ghost: DECODE[id].ghost }).notes
        if (id !== 'piano') {
          const track = pyin(xm, msr, { ...range, onProgress: (f) => hooks.progress(id, 0.6 + f * 0.4) })
          attachContours(found, track)
          tagLead(found)
        }
        posts.push(post)
      }
      if (id === 'vocals') {
        posts.push(post)
        const ns = found
        vocalsActive = (t) => (ns.some((n) => n.start <= t && n.end > t) ? 1 : 0)
      }
      notes.push(...found)
    }
    hooks.progress('classify', 0)
    if (!input.whole) try {
      info.instruments = await classifyInstruments(resample(x, sr, YAMNET_SR), await hooks.model('tagger'))
    } catch (e) { if (isAbort(e)) throw e; warnings.push(`Instrument identification failed for ${id}: ${msg(e)}`) }
    activity[id] = new Float32Array(0)
    hooks.progress(id, 1)
    hooks.progress('classify', infos.length / STEMS.length)
  }
  await hooks.done?.('tagger')
  // Chords are read from the whole recording: separation smears notes between parts and loses some.
  if (input.separated && posts.length) posts.splice(0, posts.length, await basicPitchPosteriors(mix22, await hooks.model('pitch')))
  await hooks.done?.('pitch')
  hooks.progress('classify', 1)
  // Only stems that came from one mix can leak into each other.
  if (input.separated) notes = removeBleed(notes, audio22, BP_SR).notes
  audio22.clear()
  const voice = infos.find((i) => i.id === 'vocals')
  const sung = !input.separated || !voice || !voice.instruments.length || soundsSung(voice.instruments)
  calibrate(notes, sung)
  notes = notes.filter((n) => n.confidence >= FLOOR[input.sensitivity ?? 'balanced'])
  flagNotes(notes)
  if (!sung) vocalsActive = () => 0
  if (voice && !voice.silent && !sung) warnings.push('The vocals track does not sound like singing, so most of what it contains probably belongs to other instruments.')
  if (drums.length > 20) rhythm = buildRhythm(beatTimes, downLogits, drums.map((d) => d.time), duration, source)

  // --- Harmony ------------------------------------------------------------------------------------
  hooks.progress('harmony', 0)
  const pitched = notes.length > 0
  // Read as a whole, the lowest notes stand in for the bass line.
  const bass = notes.filter((n) => (input.whole ? n.midi < 50 : n.stem === 'bass'))
  const beatGrid = beatTimes.length >= 4 ? rhythm.beats.map((b) => b.time) : Array.from({ length: Math.floor(duration / 0.5) }, (_, i) => i * 0.5)
  const h = beatChroma(posts, bass, beatGrid, duration)
  // Bass-only recordings still have a key: fold the bass line into the pitch-class content.
  h.chroma.forEach((c, i) => { for (let k = 0; k < 12; k++) c[k] += h.bass[i][k] * (posts.length ? 1.5 : 6) })
  const chords = posts.length ? detectChords(h, rhythm.downbeats) : []
  const pc = new Array<number>(12).fill(0)
  for (const n of notes) pc[n.midi % 12] += Math.min(2, n.end - n.start) * n.confidence * (n.stem === 'bass' ? 1.3 : 1)
  const sum = pc.reduce((a, b) => a + b, 0) || 1
  for (let i = 0; i < 12; i++) pc[i] /= sum
  const roots = new Array<number>(12).fill(0)
  chords.forEach((c, i) => { if (c.root >= 0) roots[c.root] += (c.end - c.start) * (i === 0 || i === chords.length - 1 ? 1.5 : 1) })
  const keys = scoreKeys(pc, chords.length ? roots : undefined)
  const regions = keyRegions(h.chroma, h.times)
  const signature = (k: { tonic: number; mode: string }) => (k.mode === 'major' ? k.tonic : (k.tonic + 3) % 12)
  const modulates = new Set(regions.map(signature)).size > 1
  // Headline key: the global estimate, or for modulating songs the key that lasts longest.
  let best = keys[0]
  if (modulates) {
    const time = new Map<string, number>()
    for (const r of regions) time.set(`${r.tonic}${r.mode}`, (time.get(`${r.tonic}${r.mode}`) ?? 0) + r.end - r.start)
    const [id] = [...time].sort((a, b) => b[1] - a[1])[0]
    const k = keys.find((q) => `${q.tonic}${q.mode}` === id)
    // Over the whole song no single key fits, so quote the confidence measured inside the key's own regions.
    if (k) { best = k; k.confidence = Math.max(...regions.filter((r) => `${r.tonic}${r.mode}` === id).map((r) => r.confidence)) }
  }
  const finalRegions = modulates ? regions : [{ tonic: best.tonic, mode: best.mode, start: 0, end: duration, confidence: best.confidence }]
  if (pitched && !modulates && best.confidence < 0.4) warnings.push('The key is ambiguous. Check the alternatives and set it by hand if needed.')
  const tw = tunings.reduce((a, t) => a + t.w, 0)
  hooks.progress('harmony', 1)

  // --- Structure -----------------------------------------------------------------------------------
  hooks.progress('structure', 0)
  const bars = barFeatures(mix22, BP_SR, rhythm.downbeats, duration, (t) => {
    const i = bisect(h.times, t); return h.chroma[Math.max(0, Math.min(h.chroma.length - 1, i))]
  }, vocalsActive, infos.filter((s) => !s.silent).map((s) => ({ id: s.id })), notes, drums)
  const sections = findSections(bars)
  hooks.progress('structure', 1)

  if (!pitched && !drums.length) warnings.push('No notes or drum hits were confident enough to report.')
  return {
    version: 1, separated: input.separated, stems: infos, notes: notes.sort((a, b) => a.start - b.start || a.midi - b.midi), drums,
    drumAnalysis: analyseDrums(drums, rhythm),
    key: { best, alternatives: keys.filter((k) => k !== best).slice(0, 4), pitchClasses: pc, regions: finalRegions, tuningCents: tw ? tunings.reduce((a, t) => a + t.cents * t.w, 0) / tw : 0 },
    scales: matchScales(pc, best), rhythm, chords, sections, warnings,
  }
}

export { PITCHED }
function loudness(x: Float32Array, sr: number): number {
  const w = Math.round(sr * 0.4), v: number[] = []
  for (let i = 0; i + w <= x.length; i += w) v.push(rms(x, i, i + w))
  return percentile(v, 0.95)
}
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

/** Shared data model. Everything here is plain JSON so it can cross workers and be saved. */

export const STEMS = ['drums', 'bass', 'vocals', 'guitar', 'piano', 'other'] as const
export type StemId = (typeof STEMS)[number]
export type PitchedStemId = Exclude<StemId, 'drums'>

export type Articulation = 'slide' | 'bend' | 'vibrato'
/** Reasons a note deserves a second look. Set by analysis, never invented for display. */
export type NoteFlag = 'octave' | 'weak' | 'short' | 'detuned'

export interface Note {
  id: string
  stem: PitchedStemId
  midi: number
  /** Measured mean frequency (Hz) when a pitch contour exists, else equal-tempered pitch. */
  freq: number
  /** Deviation of `freq` from the tempered pitch, in cents. */
  cents: number
  start: number
  end: number
  /** 1–127, estimated from the note's energy. */
  velocity: number
  /** 0–1 evidence score produced by the detector (see README, "Confidence"). */
  confidence: number
  voice?: 'lead' | 'harmony'
  articulations?: Articulation[]
  /** Pitch deviation from `midi` in cents, sampled every `dt` seconds from the note start. */
  contour?: { dt: number; cents: number[] }
  flags?: NoteFlag[]
  edited?: boolean
}

export type DrumClass = 'kick' | 'snare' | 'hihat' | 'tom' | 'cymbal' | 'other'
export interface DrumHit {
  id: string
  time: number
  cls: DrumClass
  /** General MIDI percussion key. */
  gm: number
  velocity: number
  confidence: number
}

export type Mode = 'major' | 'minor'
export interface KeyInfo { tonic: number; mode: Mode }
export interface KeyCandidate extends KeyInfo { correlation: number; confidence: number }
export interface KeyRegion extends KeyInfo { start: number; end: number; confidence: number }
export interface KeyResult {
  best: KeyCandidate
  alternatives: KeyCandidate[]
  /** Duration-weighted pitch-class distribution, sums to 1. */
  pitchClasses: number[]
  regions: KeyRegion[]
  tuningCents: number
}

export interface ScaleMatch { id: string; name: string; tonic: number; coverage: number; score: number }

export interface Beat { time: number; bar: number; beat: number }
export interface RhythmResult {
  bpm: number
  /** Share of inter-beat intervals within 8% of the median. */
  stability: number
  beatsPerBar: number
  beatUnit: 4 | 8
  meterConfidence: number
  beats: Beat[]
  downbeats: number[]
  subdivision: 'quarter' | 'eighth' | 'sixteenth' | 'triplet' | 'swing'
  source: 'model' | 'dsp'
}

export interface Chord {
  start: number
  end: number
  /** -1 means "no chord". */
  root: number
  quality: string
  bass: number
  confidence: number
}

export interface Section { start: number; end: number; label: string; group: number; confidence: number }

export interface DrumPattern { id: number; bars: number[]; grid: Partial<Record<DrumClass, number[]>>; steps: number }
export interface DrumAnalysis { patterns: DrumPattern[]; fills: { start: number; end: number; bar: number }[]; barPattern: number[] }

export interface InstrumentGuess { label: string; score: number }
export interface StemInfo {
  id: StemId
  /** RMS level in dBFS. */
  rms: number
  peak: number
  /** Share of the song during which the stem is clearly audible. */
  activity: number
  /** Independent classifier's opinion of what this stem sounds like. */
  instruments: InstrumentGuess[]
  silent: boolean
}

export interface AudioMeta {
  fileName: string
  title?: string
  artist?: string
  duration: number
  sampleRate: number
  channels: number
  codec?: string
  bitrate?: number
  lossless?: boolean
  peak: number
  rms: number
  clippedSamples: number
  /** Highest frequency with meaningful energy; low values reveal heavy lossy compression. */
  bandwidthHz: number
}

export interface Analysis {
  version: 1
  separated: boolean
  separationModel?: string
  backend?: string
  stems: StemInfo[]
  notes: Note[]
  drums: DrumHit[]
  drumAnalysis: DrumAnalysis
  key: KeyResult
  scales: ScaleMatch[]
  rhythm: RhythmResult
  chords: Chord[]
  sections: Section[]
  warnings: string[]
}

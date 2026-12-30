import type { Analysis, AudioMeta, KeyInfo, StemId } from '../engine/types'
import type { Sensitivity } from '../engine/pipeline'
import type { SolfegeSettings } from '../engine/theory/solfege'
import type { Preset } from '../audio/synth'

/** What the user told us the file contains. */
export type SourceMode = 'mix' | StemId
export interface Project {
  schema: 1
  id: string
  name: string
  createdAt: number
  updatedAt: number
  source: SourceMode
  /** A full song read as a whole, without splitting it into instruments. */
  quick?: boolean
  meta: AudioMeta
  analysis: Analysis | null
  /** User's own key; null follows the analysis. */
  keyOverride: KeyInfo | null
  /** User names for stems, for when the separator put an instrument in another stem. */
  stemNames: Partial<Record<StemId, string>>
  /** Bytes of audio stored with the project; 0 when only the analysis is kept. */
  audioBytes: number
  overview: number[]
}
export interface Settings {
  solfege: SolfegeSettings
  /** Use each section's own key when the song modulates. */
  followModulation: boolean
  sensitivity: Sensitivity
  backend: 'webgpu' | 'wasm'
  /** What splits songs in the desktop app. */
  device: 'auto' | 'processor' | 'graphics'
  noteLabel: 'name' | 'solfege' | 'both'
  colorBy: 'stem' | 'degree'
  presets: Record<Exclude<StemId, 'drums'>, Preset>
  midiBends: boolean
}
export interface ChannelState { gain: number; mute: boolean; solo: boolean; /** hear the transcription */ synth: boolean; /** hear the recording and the transcription together */ both: boolean; synthGain: number }

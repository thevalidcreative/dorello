import type { Analysis, StemId } from '../engine/types'
import type { StageId, Sensitivity } from '../engine/pipeline'
import type { PcmStereo } from '../engine/separation/demucs'
import type { ModelId } from '../engine/models/registry'

export type Backend = 'webgpu' | 'wasm'
export interface SeparateRequest { l: Float32Array; r: Float32Array; prefer: Backend; shared: boolean; lowMemory: boolean }
export interface AnalyseRequest {
  sampleRate: number
  mix: PcmStereo
  stems: Partial<Record<StemId, PcmStereo>>
  separated: boolean
  whole: boolean
  sensitivity: Sensitivity
}
export type WorkerEvent =
  | { type: 'download'; model: ModelId; loaded: number; total: number }
  | { type: 'preparing'; model: ModelId }
  | { type: 'progress'; stage: StageId; fraction: number }
  | { type: 'note'; message: string }
  | { type: 'stems'; stems: Record<StemId, PcmStereo>; backend: Backend; model: string }
  | { type: 'analysis'; analysis: Analysis }
  | { type: 'error'; message: string }

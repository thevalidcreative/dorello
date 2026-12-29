import { canShare } from '../audio/shared'
import { create } from 'zustand'
import type { StemId } from '../engine/types'
import { STEMS } from '../engine/types'
import type { StageId } from '../engine/pipeline'
import { MODELS, type ModelId } from '../engine/models/registry'
import type { PcmStereo } from '../engine/separation/demucs'
import type { AnalyseRequest, Backend, SeparateRequest, WorkerEvent } from '../workers/protocol'
import { isMobile, recordSpeed } from './capabilities'
import * as db from './db'
import { useSettings } from './settings'
import { session, useStudio } from './studio'

export interface JobStage { id: StageId; label: string; fraction: number }
export interface JobState {
  running: boolean
  projectId: string | null
  stages: JobStage[]
  download: { model: ModelId; loaded: number; total: number } | null
  preparing: boolean
  startedAt: number
  /** When separation inference began, for the remaining-time estimate. */
  inferAt: number
  error: string | null
  notes: string[]
}
const idle: JobState = { running: false, projectId: null, stages: [], download: null, preparing: false, startedAt: 0, inferAt: 0, error: null, notes: [] }
export const useJob = create<JobState>()(() => idle)

const LABEL: Record<StageId, string> = {
  separate: 'Separating instruments', rhythm: 'Finding beats and bars', drums: 'Drum hits', bass: 'Bass notes', vocals: 'Vocal melody', guitar: 'Guitar notes', piano: 'Keyboard notes', other: 'Other instruments',
  classify: 'Identifying instruments', harmony: 'Key and chords', structure: 'Song sections',
}
let worker: Worker | null = null
let reject: ((e: Error) => void) | null = null
class Cancelled extends Error {}

export function cancelJob() {
  // Terminating the worker frees its model memory at once.
  worker?.terminate(); worker = null
  reject?.(new Cancelled()); reject = null
}

function runWorker<T extends WorkerEvent['type']>(make: () => Worker, request: unknown, transfer: Transferable[], until: T): Promise<Extract<WorkerEvent, { type: T }>> {
  return new Promise((ok, fail) => {
    const w = make()
    worker = w; reject = fail
    const end = () => { w.terminate(); if (worker === w) { worker = null; reject = null } }
    w.onerror = (e) => { end(); fail(new Error(e.message || 'The audio worker stopped unexpectedly. The device may be out of memory.')) }
    w.onmessage = (ev: MessageEvent<WorkerEvent>) => {
      const m = ev.data
      if (m.type === until) { end(); ok(m as Extract<WorkerEvent, { type: T }>); return }
      if (m.type === 'error') { end(); fail(new Error(m.message)); return }
      useJob.setState((s) => {
        if (m.type === 'download') return { download: m.loaded < m.total ? { model: m.model, loaded: m.loaded, total: m.total } : null, preparing: m.loaded >= m.total && until === 'stems' }
        if (m.type === 'preparing') return { preparing: true, download: null }
        if (m.type === 'note') return { notes: [...s.notes, m.message] }
        if (m.type === 'progress') return {
          preparing: m.stage === 'separate' ? false : s.preparing,
          inferAt: m.stage === 'separate' && m.fraction > 0 && !s.inferAt ? performance.now() : s.inferAt,
          stages: s.stages.map((x) => (x.id === m.stage ? { ...x, fraction: m.fraction } : x)),
        }
        return s
      })
    }
    w.postMessage(request, transfer)
  })
}

/** Analyse the open project. Separation is skipped when stems already exist. */
export async function startJob(opts: { reseparate?: boolean; /** read the song as a whole */ quick?: boolean } = {}) {
  const st = useStudio.getState()
  const p = st.project
  if (!p || useJob.getState().running) return
  const mix = session.audio.get('mix')
  if (!mix) return
  const shared = canShare
  const full = p.source === 'mix'
  const whole = full && (opts.quick ?? (!!p.quick && !opts.reseparate))
  const wantSep = full && !whole
  const haveSep = STEMS.some((s) => session.audio.has(s))
  const doSep = wantSep && (!haveSep || !!opts.reseparate)
  const pitched: StageId[] = whole ? ['drums', 'piano'] : wantSep ? ['drums', 'bass', 'vocals', 'guitar', 'piano', 'other'] : [p.source as StageId]
  const ids: StageId[] = [...(doSep ? ['separate' as const] : []), 'rhythm', ...pitched, 'harmony', 'structure']
  useJob.setState({ ...idle, running: true, projectId: p.id, startedAt: performance.now(), stages: ids.map((id) => ({ id, label: whole && id === 'piano' ? 'All notes' : LABEL[id], fraction: 0 })) })
  const alive = () => useStudio.getState().project?.id === p.id
  let lock: { release(): Promise<void> } | null = null
  try {
    lock = await (navigator as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null
    let backendLabel: string | undefined, modelName: string | undefined
    if (doSep) {
      const pref = useSettings.getState().backend
      const prefer: Backend = pref === 'webgpu' && !isMobile() ? 'webgpu' : 'wasm'
      const l = Float32Array.from(mix.l, (v) => (v * mix.gain) / 32767), r = Float32Array.from(mix.r, (v) => (v * mix.gain) / 32767)
      const res = await runWorker(() => new Worker(new URL('../workers/separation.worker.ts', import.meta.url), { type: 'module', name: 'separation' }), { l, r, prefer, shared, lowMemory: isMobile() } satisfies SeparateRequest, [l.buffer, r.buffer], 'stems')
      const j = useJob.getState()
      recordSpeed(res.backend, (performance.now() - (j.inferAt || j.startedAt)) / 1000 / p.meta.duration)
      if (!alive()) throw new Cancelled()
      backendLabel = res.backend === 'webgpu' ? 'Graphics processor (WebGPU)' : 'Processor (WebAssembly)'
      modelName = res.model
      useJob.setState((s) => ({ preparing: false, stages: s.stages.map((x) => (x.id === 'separate' ? { ...x, fraction: 1 } : x)) }))
      useStudio.getState().setStems(res.stems)
      await persistAudio(p.id, STEMS.map((s) => [s, res.stems[s]] as [string, PcmStereo]))
    }
    const stems: AnalyseRequest['stems'] = {}
    if (wantSep) for (const s of STEMS) { const a = session.audio.get(s); if (a) stems[s] = a }
    else if (whole) { stems.drums = mix; stems.piano = mix }
    else stems[p.source as StemId] = mix
    const t0 = performance.now()
    const { analysis } = await runWorker(() => new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module', name: 'analysis' }),
      { sampleRate: 44100, mix, stems, separated: wantSep, whole, sensitivity: useSettings.getState().sensitivity } satisfies AnalyseRequest, [], 'analysis')
    recordSpeed('analysis', (performance.now() - t0) / 1000 / p.meta.duration)
    if (!alive()) throw new Cancelled()
    const prev = useStudio.getState().project!.analysis
    analysis.separationModel = modelName ?? prev?.separationModel
    analysis.backend = backendLabel ?? prev?.backend
    analysis.warnings.unshift(...useJob.getState().notes)
    if (full) {
      const { piano, ...names } = useStudio.getState().project!.stemNames
      useStudio.getState().patch({ quick: whole, stemNames: whole ? { ...names, piano: 'All notes' } : piano && piano !== 'All notes' ? { ...names, piano } : names })
      if (whole) useStudio.getState().setFocus('piano')
    }
    useStudio.getState().setAnalysis(analysis)
    useJob.setState({ ...idle })
  } catch (e) {
    if (e instanceof Cancelled) useJob.setState({ ...idle })
    else useJob.setState({ running: false, download: null, preparing: false, error: e instanceof Error ? e.message : String(e) })
  } finally { void lock?.release().catch(() => {}) }
}

export async function persistAudio(id: string, tracks: [string, PcmStereo][]) {
  try {
    await db.saveAudio(id, tracks)
    const s = useStudio.getState()
    if (s.project?.id === id) s.patch({ audioBytes: [...session.audio.values()].reduce((n, t) => n + t.l.byteLength * 2, 0) })
  } catch (e) {
    useJob.setState((s) => ({ notes: [...s.notes, db.isQuotaError(e) ? 'There is not enough browser storage to keep the separated audio. It stays available until you close this tab; delete old projects to make room.' : 'The separated audio could not be saved to this browser. It stays available until you close this tab.'] }))
  }
}
export const modelFor = (backend: Backend) => MODELS[backend === 'webgpu' ? 'demucsGpu' : 'demucs']

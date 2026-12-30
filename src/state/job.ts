import { create } from 'zustand'
import { STEMS } from '../engine/types'
import type { StageId } from '../engine/pipeline'
import type { ModelId } from '../engine/models/registry'
import type { PcmStereo } from '../engine/separation/demucs'
import { desktop } from '../platform/desktop'
import * as db from './db'
import { Cancelled, Runner, namesFor, type RunEvent } from './runner'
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
let runner: Runner | null = null
export function cancelJob() { runner?.cancel(); runner = null }

function apply(m: RunEvent) {
  useJob.setState((s) => {
    if (m.type === 'download') return { download: m.loaded < m.total ? { model: m.model, loaded: m.loaded, total: m.total } : null, preparing: m.loaded >= m.total && !!m.ends }
    if (m.type === 'preparing') return { preparing: true, download: null }
    if (m.type === 'note') return { notes: [...s.notes, m.message] }
    return {
      preparing: m.stage === 'separate' && m.fraction > 0 ? false : s.preparing,
      inferAt: m.stage === 'separate' && m.fraction > 0 && !s.inferAt ? performance.now() : s.inferAt,
      stages: s.stages.map((x) => (x.id === m.stage ? { ...x, fraction: m.fraction } : x)),
    }
  })
}

/** Analyse the open project. Separation is skipped when stems already exist. */
export async function startJob(opts: { reseparate?: boolean; /** read the song as a whole */ quick?: boolean } = {}) {
  const st = useStudio.getState()
  const p = st.project
  if (!p || useJob.getState().running) return
  const mix = session.audio.get('mix')
  if (!mix) return
  const full = p.source === 'mix'
  const whole = full && (opts.quick ?? (!!p.quick && !opts.reseparate))
  const wantSep = full && !whole
  const haveSep = STEMS.some((s) => session.audio.has(s))
  const doSep = wantSep && (!haveSep || !!opts.reseparate)
  const pitched: StageId[] = whole ? ['drums', 'piano'] : wantSep ? ['drums', 'bass', 'vocals', 'guitar', 'piano', 'other'] : [p.source as StageId]
  const ids: StageId[] = [...(doSep ? ['separate' as const] : []), 'rhythm', ...pitched, 'harmony', 'structure']
  useJob.setState({ ...idle, running: true, projectId: p.id, startedAt: performance.now(), stages: ids.map((id) => ({ id, label: whole && id === 'piano' ? 'All notes' : LABEL[id], fraction: 0 })) })
  const run = runner = new Runner(apply)
  const alive = () => useStudio.getState().project?.id === p.id
  let lock: { release(): Promise<void> } | null = null
  try {
    lock = await (navigator as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null
    let backendLabel: string | undefined, modelName: string | undefined
    if (doSep) {
      const res = await run.separate(p, mix)
      if (!alive()) throw new Cancelled()
      backendLabel = res.backend
      modelName = res.model
      useJob.setState((s) => ({ preparing: false, stages: s.stages.map((x) => (x.id === 'separate' ? { ...x, fraction: 1 } : x)) }))
      useStudio.getState().setStems(res.stems)
      await persistAudio(p.id, res.stored ? [] : STEMS.map((s) => [s, res.stems[s]] as [string, PcmStereo]))
    }
    const analysis = await run.analyse(p, session.audio, whole)
    if (!alive()) throw new Cancelled()
    const prev = useStudio.getState().project!.analysis
    analysis.separationModel = modelName ?? prev?.separationModel
    analysis.backend = backendLabel ?? prev?.backend
    analysis.warnings.unshift(...useJob.getState().notes)
    if (full) {
      useStudio.getState().patch(namesFor(useStudio.getState().project!, whole))
      if (whole) useStudio.getState().setFocus('piano')
    }
    useStudio.getState().setAnalysis(analysis)
    useJob.setState({ ...idle })
  } catch (e) {
    if (e instanceof Cancelled) useJob.setState({ ...idle })
    else useJob.setState({ running: false, download: null, preparing: false, error: e instanceof Error ? e.message : String(e) })
  } finally { if (runner === run) runner = null; void lock?.release().catch(() => {}) }
}

export async function persistAudio(id: string, tracks: [string, PcmStereo][]) {
  try {
    await db.saveAudio(id, tracks)
    const s = useStudio.getState()
    if (s.project?.id === id) s.patch({ audioBytes: [...session.audio.values()].reduce((n, t) => n + t.l.byteLength * 2, 0) })
  } catch (e) {
    useJob.setState((s) => ({ notes: [...s.notes, db.isQuotaError(e) ? 'There is not enough browser storage to keep the separated audio. It stays available until you close this tab; delete old projects to make room.' : desktop ? `The audio could not be saved: ${e instanceof Error ? e.message : e}` : 'The separated audio could not be saved to this browser. It stays available until you close this tab.'] }))
  }
}

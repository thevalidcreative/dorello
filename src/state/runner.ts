import { canShare } from '../audio/shared'
import { STEMS, type Analysis, type StemId } from '../engine/types'
import type { StageId } from '../engine/pipeline'
import type { ModelId } from '../engine/models/registry'
import type { PcmStereo } from '../engine/separation/demucs'
import type { AnalyseRequest, Backend, InferCall, InferReply, SeparateRequest, WorkerEvent } from '../workers/protocol'
import * as native from '../platform/desktop'
import { isMobile, recordSpeed } from './capabilities'
import { useSettings } from './settings'
import type { Project } from './types'

export class Cancelled extends Error {}
async function answer({ key, model, op, feeds }: InferCall): Promise<InferReply> {
  try { return { key, value: await (op === 'run' ? native.infer.run(model, feeds!) : native.infer[op](model)) } } catch (e) { return { key, error: e instanceof Error ? e.message : String(e) } }
}
export type RunEvent =
  | { type: 'download'; model: ModelId; loaded: number; total: number; ends?: boolean }
  | { type: 'preparing' }
  | { type: 'progress'; stage: StageId; fraction: number }
  | { type: 'note'; message: string }
export interface Separated { stems: Record<StemId, PcmStereo>; backend: string; model: string; /** already on disk */ stored: boolean }

/** Analyses one song. It knows nothing about what is on screen, so a queue can use it too. */
export class Runner {
  private stop: (() => void) | null = null
  private cancelled = false
  constructor(private on: (e: RunEvent) => void) {}
  /** Frees the model memory at once. */
  cancel() { this.cancelled = true; this.stop?.(); this.stop = null }

  private worker<T extends 'stems' | 'analysis'>(w: Worker, request: unknown, transfer: Transferable[], until: T): Promise<Extract<WorkerEvent, { type: T }>> {
    return new Promise((ok, fail) => {
      if (this.cancelled) { w.terminate(); fail(new Cancelled()); return }
      const end = () => { w.terminate(); this.stop = null }
      this.stop = () => { end(); fail(new Cancelled()) }
      w.onerror = (e) => { end(); fail(new Error(e.message || 'The audio worker stopped unexpectedly. The device may be out of memory.')) }
      w.onmessage = (ev: MessageEvent<WorkerEvent>) => {
        const m = ev.data
        if (m.type === until) { end(); ok(m as Extract<WorkerEvent, { type: T }>) }
        else if (m.type === 'error') { end(); fail(new Error(m.message)) }
        else if (m.type === 'infer') void answer(m).then((r) => w.postMessage(r))
        else if (m.type === 'download') this.on({ ...m, ends: until === 'stems' })
        else if (m.type === 'preparing' || m.type === 'note' || m.type === 'progress') this.on(m)
      }
      w.postMessage(request, transfer)
    })
  }

  async separate(p: Project, mix: PcmStereo): Promise<Separated> {
    if (this.cancelled) throw new Cancelled()
    if (native.desktop) return this.separateNative(p)
    const prefer: Backend = useSettings.getState().backend === 'webgpu' && !isMobile() ? 'webgpu' : 'wasm'
    const l = Float32Array.from(mix.l, (v) => (v * mix.gain) / 32767), r = Float32Array.from(mix.r, (v) => (v * mix.gain) / 32767)
    const t0 = performance.now()
    let began = 0
    const on = this.on
    this.on = (e) => { if (e.type === 'progress' && e.fraction > 0) began ||= performance.now(); on(e) }
    try {
      const res = await this.worker(new Worker(new URL('../workers/separation.worker.ts', import.meta.url), { type: 'module', name: 'separation' }), { l, r, prefer, shared: canShare, lowMemory: isMobile() } satisfies SeparateRequest, [l.buffer, r.buffer], 'stems')
      recordSpeed(res.backend, (performance.now() - (began || t0)) / 1000 / p.meta.duration)
      return { stems: res.stems, backend: res.backend === 'webgpu' ? 'Graphics processor (WebGPU)' : 'Processor (WebAssembly)', model: res.model, stored: false }
    } finally { this.on = on }
  }

  /** The desktop app splits from disk to disk; only the results are read back. */
  private async separateNative(p: Project): Promise<Separated> {
    const job = native.split(p.id, useSettings.getState().device, (s) => {
      if (s.type === 'download') this.on({ ...s, model: 'demucsGpu', ends: true })
      else if (s.type === 'progress') this.on({ type: 'progress', stage: 'separate', fraction: s.fraction })
      else this.on(s)
    })
    // The current segment is still finished in the background; there is no need to wait for it.
    const stopped = new Promise<null>((ok) => { this.stop = () => { job.cancel(); ok(null) } })
    const res = await Promise.race([job.done, stopped]).finally(() => { this.stop = null })
    if (!res) throw new Cancelled()
    recordSpeed('native', res.seconds / p.meta.duration)
    const stems = await native.loadAudio(p.id, canShare, (t) => t !== 'mix') as Map<StemId, PcmStereo>
    return { stems: Object.fromEntries(stems) as Record<StemId, PcmStereo>, backend: res.device === 'graphics' ? 'Graphics card' : 'Processor', model: 'HT-Demucs 6-stem', stored: true }
  }

  async analyse(p: Project, audio: ReadonlyMap<string, PcmStereo>, whole: boolean): Promise<Analysis> {
    const mix = audio.get('mix')!
    const separated = p.source === 'mix' && !whole
    const stems: AnalyseRequest['stems'] = {}
    if (separated) for (const s of STEMS) { const a = audio.get(s); if (a) stems[s] = a }
    else if (whole) { stems.drums = mix; stems.piano = mix }
    else stems[p.source as StemId] = mix
    const t0 = performance.now()
    const { analysis } = await this.worker(new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module', name: 'analysis' }),
      { sampleRate: 44100, mix, stems, separated, whole, sensitivity: useSettings.getState().sensitivity, native: native.desktop } satisfies AnalyseRequest, [], 'analysis')
    recordSpeed('analysis', (performance.now() - t0) / 1000 / p.meta.duration)
    return analysis
  }
}

/** How a song was read decides what its parts are called. */
export function namesFor(p: Project, whole: boolean): Pick<Project, 'quick' | 'stemNames'> {
  const { piano, ...names } = p.stemNames
  return { quick: whole, stemNames: whole ? { ...names, piano: 'All notes' } : piano && piano !== 'All notes' ? { ...names, piano } : names }
}

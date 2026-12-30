import { analyse } from '../engine/pipeline'
import type { Infer } from '../engine/models/infer'
import type { ModelId } from '../engine/models/registry'
import { pcmToMono } from '../engine/separation/demucs'
import { loadModel } from './ortWeb'
import type { AnalyseRequest, InferCall, InferReply, WorkerEvent } from './protocol'

const post = (e: WorkerEvent) => self.postMessage(e)

const FILE: Partial<Record<ModelId, string>> = { pitch: 'basic_pitch', drums: 'oaf_drums', beat: 'beat_this_small0', tagger: 'yamnet' }
const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>()
let calls = 0
function ask<T>(model: string, op: InferCall['op'], feeds?: InferCall['feeds']): Promise<T> {
  return new Promise((ok, fail) => { const key = calls++; waiting.set(key, { ok: ok as (v: unknown) => void, fail }); post({ type: 'infer', key, model, op, feeds }) })
}
async function nativeModel(id: ModelId): Promise<Infer> {
  const file = FILE[id]!
  const names = await ask<{ inputs: string[]; outputs: string[] }>(file, 'open')
  return { ...names, run: (feeds) => ask(file, 'run', feeds), release: () => ask(file, 'close') }
}

self.onmessage = async (ev: MessageEvent<AnalyseRequest | InferReply>) => {
  if ('key' in ev.data) {
    const { key, value, error } = ev.data, w = waiting.get(key)
    waiting.delete(key)
    if (error !== undefined) w?.fail(new Error(error)); else w?.ok(value)
    return
  }
  const { sampleRate, mix, stems, separated, whole, sensitivity, native } = ev.data
  const models = new Map<ModelId, Promise<Infer>>()
  let last = ''
  try {
    const analysis = await analyse(
      { sampleRate, mix: pcmToMono(mix), stem: (id) => (stems[id] ? pcmToMono(stems[id]) : null), separated, whole, sensitivity },
      {
        model: (id) => {
          let m = models.get(id)
          if (!m) { m = native ? nativeModel(id) : loadModel(id, (loaded, total) => post({ type: 'download', model: id, loaded, total })); models.set(id, m) }
          return m
        },
        done: async (id) => { const m = models.get(id); models.delete(id); await (await m?.catch(() => null))?.release().catch(() => {}) },
        progress: (stage, fraction) => {
          const k = `${stage}${Math.round(fraction * 50)}`
          if (k !== last) { last = k; post({ type: 'progress', stage, fraction }) }
        },
      },
    )
    post({ type: 'analysis', analysis })
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) })
  }
}

import { analyse } from '../engine/pipeline'
import type { Infer } from '../engine/models/infer'
import type { ModelId } from '../engine/models/registry'
import { pcmToMono } from '../engine/separation/demucs'
import { loadModel } from './ortWeb'
import type { AnalyseRequest, WorkerEvent } from './protocol'

const post = (e: WorkerEvent) => self.postMessage(e)

self.onmessage = async (ev: MessageEvent<AnalyseRequest>) => {
  const { sampleRate, mix, stems, separated, whole, sensitivity } = ev.data
  const models = new Map<ModelId, Promise<Infer>>()
  let last = ''
  try {
    const analysis = await analyse(
      { sampleRate, mix: pcmToMono(mix), stem: (id) => (stems[id] ? pcmToMono(stems[id]) : null), separated, whole, sensitivity },
      {
        model: (id) => {
          let m = models.get(id)
          if (!m) { m = loadModel(id, (loaded, total) => post({ type: 'download', model: id, loaded, total })); models.set(id, m) }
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

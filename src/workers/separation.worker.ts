import type { Infer } from '../engine/models/infer'
import { MODELS } from '../engine/models/registry'
import { DEMUCS_SEGMENT, separate } from '../engine/separation/demucs'
import { loadModel } from './ortWeb'
import type { Backend, SeparateRequest, WorkerEvent } from './protocol'

const post = (e: WorkerEvent, transfer: Transferable[] = []) => self.postMessage(e, { transfer })

/** Demucs stems add up to the input. Some GPU drivers return garbage without an error, so check the first segments. */
function verified(m: Infer): Infer {
  let checked = 0
  return {
    ...m,
    async run(feeds) {
      const out = await m.run(feeds)
      if (checked < 2) {
        const x = Object.values(feeds)[0].data, y = out[m.outputs[0]].data
        const N = DEMUCS_SEGMENT
        let err = 0, ref = 0
        for (let i = 0; i < 2 * N; i += 7) {
          let s = 0
          for (let k = 0; k < 6; k++) s += y[k * 2 * N + i]
          err += (s - x[i]) ** 2; ref += x[i] ** 2
        }
        if (ref > 1) { checked++; if (!(err < 0.25 * ref)) throw new Error('the graphics driver returned wrong results') }
      }
      return out
    },
  }
}

self.onmessage = async (ev: MessageEvent<SeparateRequest>) => {
  const { l, r, prefer, shared, lowMemory: small } = ev.data
  const alloc = (n: number) => new Int16Array(shared ? new SharedArrayBuffer(n * 2) : new ArrayBuffer(n * 2))
  const run = async (backend: Backend, lowMemory = false) => {
    const id = backend === 'webgpu' ? 'demucsGpu' : 'demucs'
    const raw = await loadModel(id, (loaded, total) => post({ type: 'download', model: id, loaded, total }), lowMemory)
    post({ type: 'preparing', model: id })
    const model = backend === 'webgpu' ? verified(raw) : raw
    const stems = await separate(l, r, model, { alloc, onProgress: (fraction) => post({ type: 'progress', stage: 'separate', fraction }) })
    await raw.release().catch(() => {})
    const transfer = shared ? [] : Object.values(stems).flatMap((s) => [s.l.buffer as ArrayBuffer, s.r.buffer as ArrayBuffer])
    post({ type: 'stems', stems, backend, model: MODELS[id].name }, transfer)
  }
  try {
    if (prefer === 'webgpu') {
      try { return await run('webgpu') } catch (e) {
        post({ type: 'note', message: `GPU separation failed (${e instanceof Error ? e.message : String(e)}), so it ran on the processor instead.` })
        post({ type: 'progress', stage: 'separate', fraction: 0 })
      }
    }
    try { await run('wasm', small) } catch (e) {
      if (small || !outOfMemory(e)) throw e
      post({ type: 'note', message: 'Memory is short, so separation is running in a slower low-memory mode.' })
      post({ type: 'progress', stage: 'separate', fraction: 0 })
      await run('wasm', true)
    }
  } catch (e) {
    console.error('Separation failed:', e)
    post({ type: 'error', message: explain(e) })
  }
}

const outOfMemory = (e: unknown) => /memory|allocat|bad_alloc|RangeError/i.test(String(e))
function explain(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  if (outOfMemory(e)) return 'The device ran out of memory while separating instruments.'
  return m
}

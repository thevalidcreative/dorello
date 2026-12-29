import * as ort from 'onnxruntime-node'
import type { Infer } from '../src/engine/models/infer'
/** onnxruntime-node behind the same interface the browser workers use. */
export async function nodeInfer(path: string, threads = 4): Promise<Infer> {
  const s = await ort.InferenceSession.create(path, { intraOpNumThreads: threads, graphOptimizationLevel: 'all', logSeverityLevel: 3 })
  return {
    inputs: s.inputNames, outputs: s.outputNames,
    async run(feeds) {
      const f = Object.fromEntries(Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor('float32', t.data, t.dims)]))
      const r = await s.run(f)
      return Object.fromEntries(Object.entries(r).map(([k, t]) => [k, { data: t.data as Float32Array, dims: t.dims }]))
    },
    release: () => s.release(),
  }
}

import { canShare } from '../audio/shared'
import type { Infer } from '../engine/models/infer'
import { MODELS, type ModelId } from '../engine/models/registry'
import { fetchModel } from './modelCache'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import wasmMjs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import gpuUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import gpuMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'

const abs = (u: string) => new URL(u, self.location.origin).href
export const threads = () => (canShare ? Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4)) : 1)

export async function loadModel(id: ModelId, onDownload: (loaded: number, total: number) => void, lowMemory = false): Promise<Infer> {
  const spec = MODELS[id]
  const bytes = await fetchModel(spec, onDownload)
  // Only the WebGPU build pays for the larger runtime.
  const ort = spec.webgpu ? await import('onnxruntime-web/webgpu') : await import('onnxruntime-web/wasm')
  ort.env.wasm.wasmPaths = spec.webgpu ? { wasm: abs(gpuUrl), mjs: abs(gpuMjs) } : { wasm: abs(wasmUrl), mjs: abs(wasmMjs) }
  ort.env.wasm.numThreads = threads()
  ort.env.logLevel = 'error'
  const session = await ort.InferenceSession.create(bytes, {
    logSeverityLevel: 3,
    executionProviders: spec.webgpu ? ['webgpu', 'wasm'] : ['wasm'],
    // Folding Demucs' large constants needs more than the 4 GB a page can address, so they are computed
    // per run. Without any graph rewriting it runs in under 1 GB, about 20% slower.
    ...(id === 'demucs' || id === 'demucsGpu'
      ? { graphOptimizationLevel: lowMemory ? 'disabled' as const : 'basic' as const, extra: { optimization: { constant_folding_max_output_size_in_bytes: '1000000' } } }
      : { graphOptimizationLevel: 'all' as const }),
  })
  return {
    inputs: session.inputNames,
    outputs: session.outputNames,
    async run(feeds) {
      const f = Object.fromEntries(Object.entries(feeds).map(([k, t]) => [k, new ort.Tensor('float32', t.data, t.dims)]))
      const r = await session.run(f)
      return Object.fromEntries(Object.entries(r).map(([k, t]) => [k, { data: t.data as Float32Array, dims: t.dims }]))
    },
    release: () => session.release(),
  }
}

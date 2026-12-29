/** Minimal inference interface so engines run on onnxruntime-web (app) and onnxruntime-node (tests). */
export interface TensorLike { data: Float32Array; dims: readonly number[] }
export interface Infer {
  inputs: readonly string[]
  outputs: readonly string[]
  run(feeds: Record<string, TensorLike>): Promise<Record<string, TensorLike>>
  release(): Promise<void>
}
export type Progress = (fraction: number) => void

/** Every model the app can load, pinned to an exact file by SHA-256. */
export type ModelId = 'demucs' | 'demucsGpu' | 'pitch' | 'drums' | 'beat' | 'tagger'
export interface ModelSpec {
  id: ModelId
  name: string
  purpose: string
  url: string
  bytes: number
  sha256: string
  license: string
  source: string
  /** Rough peak memory while running. */
  memoryMB: number
  webgpu: boolean
  note?: string
}
const HF = 'https://huggingface.co'
const local = (f: string) => `${(import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'}models/${f}`

export const MODELS: Record<ModelId, ModelSpec> = {
  demucs: {
    id: 'demucs', name: 'HT-Demucs 6-stem', purpose: 'Separates drums, bass, vocals, guitar, piano and other',
    url: `${HF}/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx`,
    bytes: 136428532, sha256: '7ce55792e2231c93fbf92de95f5fd5b3a5e6c89f7db690dfd693e8f1dce56869',
    license: 'MIT', source: 'https://github.com/facebookresearch/demucs', memoryMB: 2500, webgpu: false,
    note: 'Runs on the processor.',
  },
  demucsGpu: {
    id: 'demucsGpu', name: 'HT-Demucs 6-stem (GPU build)', purpose: 'The same separator, prepared for WebGPU',
    url: `${HF}/kramp/htdemucs-6s-webgpu-onnx/resolve/0c850a01007f48d94900b21b49a0d0ae1a17239f/htdemucs_6s.onnx`,
    bytes: 284797240, sha256: 'a3f5050696cda4b2344d465123acb21ee699dad7d0634dba1d282497a04ac86a',
    license: 'MIT', source: 'https://github.com/facebookresearch/demucs', memoryMB: 2200, webgpu: true,
    note: 'Larger download, used only when WebGPU is available.',
  },
  pitch: {
    id: 'pitch', name: 'Basic Pitch', purpose: 'Polyphonic note detection',
    url: local('basic_pitch.onnx'), bytes: 230444, sha256: '2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec',
    license: 'Apache-2.0', source: 'https://github.com/spotify/basic-pitch', memoryMB: 150, webgpu: false,
  },
  drums: {
    id: 'drums', name: 'Onsets and Frames Drums', purpose: 'Drum hit detection and classification',
    url: local('oaf_drums.onnx'), bytes: 5966247, sha256: '23d4b05ce7e9715bdb4396823d68bc886e8a958fa9f6266c0f7132b78098b521',
    license: 'Apache-2.0', source: 'https://github.com/magenta/magenta/tree/main/magenta/models/onsets_frames_transcription', memoryMB: 250, webgpu: false,
  },
  beat: {
    id: 'beat', name: 'Beat This! (small)', purpose: 'Beats and downbeats',
    url: local('beat_this_small0.onnx'), bytes: 6220995, sha256: '490e8cb654e142fcff5636dd075c3b26e7bfefd4a7227ca536457add78f92f5b',
    license: 'MIT', source: 'https://github.com/CPJKU/beat_this', memoryMB: 400, webgpu: false,
  },
  tagger: {
    id: 'tagger', name: 'YAMNet', purpose: 'Checks what each stem sounds like',
    url: local('yamnet.onnx'), bytes: 8091015, sha256: 'fbf4fade7eaae40f475b313b9b3bbcf12b1597d6688b348d4b23d60d56a1f267',
    license: 'Apache-2.0', source: 'https://github.com/tensorflow/models/tree/master/research/audioset/yamnet', memoryMB: 100, webgpu: false,
  },
}

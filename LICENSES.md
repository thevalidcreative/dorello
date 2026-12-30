# Third-party material

| Item | Where | Licence | Source |
| --- | --- | --- | --- |
| HT-Demucs 6-stem, ONNX, fp16 weights (136 MB) | downloaded from Hugging Face by the browser | MIT | [facebookresearch/demucs](https://github.com/facebookresearch/demucs), export by [StemSplitio](https://huggingface.co/StemSplitio/htdemucs-6s-onnx) |
| HT-Demucs 6-stem, WebGPU export (285 MB) | downloaded from Hugging Face by the desktop app, or by the browser if chosen | MIT | same model, export by [kramp](https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx) |
| Basic Pitch | `public/models/basic_pitch.onnx` | Apache-2.0 | [spotify/basic-pitch](https://github.com/spotify/basic-pitch) |
| Onsets and Frames, drums | `public/models/oaf_drums.onnx` | Apache-2.0 | [magenta/magenta](https://github.com/magenta/magenta) |
| Beat This! small | `public/models/beat_this_small0.onnx` (weights stored as fp16) | MIT | [CPJKU/beat_this](https://github.com/CPJKU/beat_this) |
| YAMNet | `public/models/yamnet.onnx` (weights stored as fp16) | Apache-2.0 | [tensorflow/models](https://github.com/tensorflow/models/tree/master/research/audioset/yamnet) |
| Instrument samples | `public/samples` | MIT | rendered from FluidR3 GM by Frank Wen |
| Demo song | `public/demo` | made for this project | rendered from FluidR3 GM |
| Archivo typeface | npm `@fontsource-variable/archivo` | OFL-1.1 | [Omnibus-Type](https://github.com/Omnibus-Type/Archivo) |

The JavaScript dependencies are MIT, BSD-3-Clause, ISC or similar; see `package.json`.

The desktop app also contains:

| Item | Licence | Source |
| --- | --- | --- |
| ONNX Runtime, with its WebGPU libraries | MIT, Copyright (c) Microsoft Corporation | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime) and its [third-party notices](https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt) |
| Tauri | MIT or Apache-2.0 | [tauri-apps/tauri](https://github.com/tauri-apps/tauri) |
| ort | MIT or Apache-2.0 | [pykeio/ort](https://github.com/pykeio/ort) |
| Symphonia (audio decoders) | MPL-2.0, unmodified | [pdeljanov/Symphonia](https://github.com/pdeljanov/Symphonia) |

Its other Rust dependencies are MIT, Apache-2.0, BSD, ISC, Zlib, Unicode-3.0, CDLA-Permissive-2.0 or, unmodified, MPL-2.0; see `src-tauri/Cargo.lock`.

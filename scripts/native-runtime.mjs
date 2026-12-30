// Copies ONNX Runtime for this system out of node_modules into the desktop app's resources.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const from = join(root, 'node_modules/onnxruntime-node/bin/napi-v6', process.platform, process.env.DORELLO_ARCH ?? process.arch)
const to = join(root, 'src-tauri/runtime')
const files = readdirSync(from)
const pick = { linux: { 'libonnxruntime.so.1': 'libonnxruntime.so' }, darwin: { 'libonnxruntime.1.dylib': 'libonnxruntime.dylib' }, win32: Object.fromEntries(files.filter((f) => f.endsWith('.dll')).map((f) => [f, f])) }[process.platform]
rmSync(to, { recursive: true, force: true })
mkdirSync(to, { recursive: true })
for (const [a, b] of Object.entries(pick)) copyFileSync(join(from, a), join(to, b))
console.log(`ONNX Runtime for ${process.platform}: ${Object.values(pick).join(', ')}`)

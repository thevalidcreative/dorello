/** The bridge to the desktop app. In a browser `desktop` is false and nothing else here is used. */
import { Channel, invoke } from '@tauri-apps/api/core'
import type { PcmStereo } from '../engine/separation/demucs'
import type { Project } from '../state/types'

export const desktop = '__TAURI_INTERNALS__' in globalThis
/** The website shows this link once it is set, which should be when the first release is out. */
export const RELEASES: string | null = null

export type Device = 'processor' | 'graphics'
export interface Verdict { processor: number | null; graphics: number | null; problem: string | null }
export interface Computer { cores: number; memoryGB: number; model: boolean; verdict: Verdict }
export type Step = { type: 'download'; loaded: number; total: number } | { type: 'preparing' } | { type: 'progress'; fraction: number } | { type: 'note'; message: string }

const CANCELLED = 'cancelled'
/** Commands fail with plain strings. */
const call = <T>(cmd: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> =>
  invoke<T>(cmd, args, headers && { headers }).catch((e) => { throw e instanceof Error ? e : new Error(String(e)) })

let jobs = 0
/** Work that reports steps and can be stopped. Resolves to null when stopped. */
function job<T>(cmd: string, args: Record<string, unknown>, onStep: (s: Step) => void) {
  const id = `${Date.now()}-${jobs++}`
  const steps = new Channel<Step>()
  steps.onmessage = onStep
  const done = call<T>(cmd, { ...args, job: id, steps }).catch((e: Error) => { if (e.message === CANCELLED) return null; throw e })
  return { done, cancel: () => void call('cancel', { job: id }) }
}
export const split = (id: string, device: 'auto' | Device, onStep: (s: Step) => void) => job<{ device: Device; seconds: number }>('split', { id, device }, onStep)
export const downloadModel = (onStep: (s: Step) => void) => job<object>('model_download', {}, onStep)
export const compareDevices = (onStep: (s: Step) => void) => job<Verdict>('compare_devices', {}, onStep)
export const removeModel = () => call<void>('model_remove')
export const computer = () => call<Computer>('computer')

export const listProjects = () => call<Project[]>('library_list')
export const loadProject = async (id: string) => { const s = await call<string | null>('library_load', { id }); return s ? (JSON.parse(s) as Project) : undefined }
export const saveProject = (p: Project) => call<void>('library_save', { json: JSON.stringify(p) })
export const deleteProject = (id: string) => call<void>('library_delete', { id })
export const usage = () => call<{ folder: string; bytes: number }>('library_usage')
export const reveal = (id?: string) => call<void>('library_reveal', { id: id ?? null })

export async function saveAudio(id: string, tracks: Iterable<[string, PcmStereo]>) {
  for (const [track, t] of tracks) {
    const b = new Int16Array(t.l.length * 2)
    b.set(t.l); b.set(t.r, t.l.length)
    await call('audio_save', new Uint8Array(b.buffer), { 'x-song': id, 'x-track': track, 'x-gain': String(t.gain) })
  }
}
export async function loadAudio(id: string, shared: boolean, only?: (track: string) => boolean): Promise<Map<string, PcmStereo>> {
  const out = new Map<string, PcmStereo>()
  for (const [track, gain] of await call<[string, number][]>('audio_tracks', { id })) {
    if (only && !only(track)) continue
    let b = await call<ArrayBuffer | SharedArrayBuffer>('audio_load', { id, track })
    if (shared) { const s = new SharedArrayBuffer(b.byteLength); new Uint8Array(s).set(new Uint8Array(b)); b = s }
    const n = b.byteLength / 4
    out.set(track, { l: new Int16Array(b, 0, n), r: new Int16Array(b, n * 2, n), gain })
  }
  return out
}
/** Asks where to save. False when the person cancels. */
/** For files the web view cannot open. */
export async function decodeAudio(bytes: ArrayBuffer): Promise<{ rate: number; channels: Float32Array<ArrayBuffer>[] }> {
  const b = await call<ArrayBuffer>('decode_audio', new Uint8Array(bytes)), [rate, n] = new Uint32Array(b, 0, 2), size = (b.byteLength - 8) / 4 / n
  return { rate, channels: Array.from({ length: n }, (_, c) => new Float32Array(b, 8 + c * size * 4, size)) }
}
export const saveFile = async (b: Blob, name: string) => call<boolean>('save_file', new Uint8Array(await b.arrayBuffer()), { 'x-name': encodeURIComponent(name) })

/** The small models run natively too, because many system web views allow only one thread. */
export const infer = {
  open: (model: string) => call<{ inputs: string[]; outputs: string[] }>('infer_open', { model }),
  close: (model: string) => call<void>('infer_close', { model }),
  async run(model: string, feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) {
    const list = Object.entries(feeds), body = new Float32Array(list.reduce((n, [, t]) => n + t.data.length, 0))
    let at = 0
    for (const [, t] of list) { body.set(t.data, at); at += t.data.length }
    const b = await call<ArrayBuffer>('infer_run', new Uint8Array(body.buffer), { 'x-model': model, 'x-shapes': JSON.stringify(list.map(([name, t]) => ({ name, dims: t.dims }))) })
    const n = new DataView(b).getUint32(0, true)
    at = 4 + n
    return Object.fromEntries((JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n))) as { name: string; dims: number[] }[]).map(({ name, dims }) => {
      const data = new Float32Array(b, at, dims.reduce((x, y) => x * y, 1))
      at += data.byteLength
      return [name, { data, dims }]
    }))
  },
}

export const selftest = {
  songs: () => call<string[] | null>('selftest'),
  file: (name: string) => call<ArrayBuffer>('selftest_file', { name }),
  done: (report: object, ok: boolean) => call<void>('selftest_done', { report: JSON.stringify(report, null, 1), ok }),
}

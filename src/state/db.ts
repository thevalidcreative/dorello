import { openDB, type DBSchema } from 'idb'
import type { PcmStereo } from '../engine/separation/demucs'
import * as disk from '../platform/desktop'
import type { Project } from './types'

/** In a browser projects live in IndexedDB; the desktop app keeps them as files instead. Audio sits in its own store so the library loads instantly. */
interface Schema extends DBSchema {
  projects: { key: string; value: Project }
  audio: { key: string; value: { l: ArrayBuffer; r: ArrayBuffer; gain: number } }
}
// Early name, kept so songs saved before the rename are still found.
const db = () => openDB<Schema>('dorelo', 1, { upgrade(d) { d.createObjectStore('projects', { keyPath: 'id' }); d.createObjectStore('audio') } })
let conn: ReturnType<typeof db> | null = null
const get = () => (conn ??= db().catch((e) => { conn = null; throw e }))

export async function listProjects(): Promise<Project[]> { if (disk.desktop) return disk.listProjects(); return (await (await get()).getAll('projects')).sort((a, b) => b.updatedAt - a.updatedAt) }
export async function loadProject(id: string) { if (disk.desktop) return disk.loadProject(id); return (await get()).get('projects', id) }
export async function saveProject(p: Project) { if (disk.desktop) return disk.saveProject(p); await (await get()).put('projects', p) }
export async function deleteProject(id: string) { if (disk.desktop) return disk.deleteProject(id); const d = await get(); await d.delete('projects', id); await deleteAudio(id) }

export async function saveAudio(id: string, tracks: Iterable<[string, PcmStereo]>) {
  if (disk.desktop) return disk.saveAudio(id, tracks)
  const d = await get()
  // One transaction per track keeps the peak memory of the copies low. SharedArrayBuffers can't be stored, so copy.
  for (const [k, t] of tracks) await d.put('audio', { l: new Int16Array(t.l).buffer, r: new Int16Array(t.r).buffer, gain: t.gain }, `${id}/${k}`)
}
export async function loadAudio(id: string, shared: boolean): Promise<Map<string, PcmStereo>> {
  if (disk.desktop) return disk.loadAudio(id, shared)
  const d = await get()
  const keys = (await d.getAllKeys('audio', IDBKeyRange.bound(`${id}/`, `${id}/\uffff`))) as string[]
  const out = new Map<string, PcmStereo>()
  const own = (b: ArrayBuffer) => { if (!shared) return new Int16Array(b); const s = new Int16Array(new SharedArrayBuffer(b.byteLength)); s.set(new Int16Array(b)); return s }
  for (const k of keys) { const v = await d.get('audio', k); if (v) out.set(k.slice(id.length + 1), { l: own(v.l), r: own(v.r), gain: v.gain }) }
  return out
}
export async function deleteAudio(id: string) { await (await get()).delete('audio', IDBKeyRange.bound(`${id}/`, `${id}/\uffff`)) }
export async function storageUse(): Promise<{ usage: number; quota: number; folder?: string } | null> {
  if (disk.desktop) return disk.usage().then((u) => ({ usage: u.bytes, quota: 0, folder: u.folder }), () => null)
  const e = await navigator.storage?.estimate?.().catch(() => null)
  return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : null
}
export const isQuotaError = (e: unknown) => e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22)

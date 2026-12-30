import { STEMS, type Analysis, type Note } from '../engine/types'
import type { PcmStereo } from '../engine/separation/demucs'
import { uid } from '../engine/dsp/util'
import { desktop, saveFile } from '../platform/desktop'
import type { Project } from './types'

/**
 * Project file: "DORELL1", a 32-bit little-endian header length, a JSON header, then raw 16-bit
 * little-endian PCM for each track in header order (left channel, then right).
 */
const MAGIC = 'DORELL1'
/** Written before the app was renamed. The layout is the same. */
const OLD_MAGIC = ['SOLFA1\n', 'DORELO1']
interface Header { project: Project; tracks: { id: string; samples: number; gain: number }[] }

export function writeProject(project: Project, audio: Map<string, PcmStereo>): Blob {
  const h: Header = { project: { ...project, audioBytes: 0 }, tracks: [...audio].map(([id, t]) => ({ id, samples: t.l.length, gain: t.gain })) }
  const json = new TextEncoder().encode(JSON.stringify(h))
  const len = new DataView(new ArrayBuffer(4)); len.setUint32(0, json.length, true)
  const parts: BlobPart[] = [MAGIC, len.buffer as ArrayBuffer, json]
  for (const t of audio.values()) parts.push(new Blob([new Int16Array(t.l)]), new Blob([new Int16Array(t.r)]))
  return new Blob(parts, { type: 'application/octet-stream' })
}

export async function readProject(file: Blob, shared: boolean): Promise<{ project: Project; audio: Map<string, PcmStereo> }> {
  const bad = () => new Error('This is not a Dorello project file, or it is damaged.')
  if (![MAGIC, ...OLD_MAGIC].includes(await file.slice(0, 7).text())) throw bad()
  const n = new DataView(await file.slice(7, 11).arrayBuffer()).getUint32(0, true)
  if (n > file.size) throw bad()
  let h: Header
  try { h = JSON.parse(await file.slice(11, 11 + n).text()) } catch { throw bad() }
  const project = checkProject(h.project)
  if (!project) throw bad()
  const audio = new Map<string, PcmStereo>()
  let at = 11 + n
  const read = async (samples: number) => {
    const b = await file.slice(at, at + samples * 2).arrayBuffer()
    if (b.byteLength !== samples * 2) throw bad()
    at += samples * 2
    if (!shared) return new Int16Array(b)
    const s = new Int16Array(new SharedArrayBuffer(b.byteLength)); s.set(new Int16Array(b)); return s
  }
  for (const t of Array.isArray(h.tracks) ? h.tracks : []) {
    if (!(t.id === 'mix' || (STEMS as readonly string[]).includes(t.id)) || !Number.isInteger(t.samples) || t.samples < 1 || t.samples > 44100 * 7200) throw bad()
    audio.set(t.id, { l: await read(t.samples), r: await read(t.samples), gain: num(t.gain) && t.gain > 0 && t.gain <= 8 ? t.gain : 1 })
  }
  const now = Date.now()
  return { project: { ...project, id: uid(), createdAt: now, updatedAt: now, audioBytes: 0 }, audio }
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
/** Files come from outside, so everything the app computes with is checked first. */
export function checkProject(p: Project | undefined): Project | null {
  if (!p || p.schema !== 1 || typeof p.name !== 'string' || !p.meta || !num(p.meta.duration) || p.meta.duration <= 0) return null
  if (p.source !== 'mix' && !(STEMS as readonly string[]).includes(p.source)) return null
  if (p.analysis && !checkAnalysis(p.analysis)) return null
  if (p.keyOverride && !okKey(p.keyOverride)) return null
  return { ...p, name: p.name.slice(0, 200), stemNames: p.stemNames ?? {}, overview: Array.isArray(p.overview) ? p.overview.filter(num) : [], keyOverride: p.keyOverride ?? null, analysis: p.analysis ?? null }
}
const okKey = (k: { tonic: number; mode: string }) => k && Number.isInteger(k.tonic) && k.tonic >= 0 && k.tonic < 12 && (k.mode === 'major' || k.mode === 'minor')
const okNote = (n: Note) => n && typeof n.id === 'string' && Number.isInteger(n.midi) && n.midi >= 0 && n.midi <= 127 && num(n.start) && num(n.end) && n.end > n.start && num(n.freq) && num(n.cents) && num(n.velocity) && num(n.confidence) && (STEMS as readonly string[]).includes(n.stem) && (!n.contour || (num(n.contour.dt) && Array.isArray(n.contour.cents)))
function checkAnalysis(a: Analysis): boolean {
  return a.version === 1 && [a.stems, a.notes, a.drums, a.scales, a.chords, a.sections, a.warnings].every(Array.isArray)
    && a.notes.every(okNote) && a.drums.every((d) => num(d.time) && num(d.velocity) && num(d.confidence) && num(d.gm) && typeof d.cls === 'string')
    && !!a.key && okKey(a.key.best) && num(a.key.best.confidence) && Array.isArray(a.key.regions) && a.key.regions.every((r) => okKey(r) && num(r.start) && num(r.end)) && Array.isArray(a.key.alternatives) && a.key.alternatives.every(okKey) && Array.isArray(a.key.pitchClasses) && a.key.pitchClasses.length === 12 && a.key.pitchClasses.every(num)
    && !!a.rhythm && num(a.rhythm.bpm) && num(a.rhythm.beatsPerBar) && Array.isArray(a.rhythm.beats) && a.rhythm.beats.every((b) => num(b.time) && num(b.bar) && num(b.beat)) && Array.isArray(a.rhythm.downbeats)
    && a.chords.every((c) => num(c.start) && num(c.end) && Number.isInteger(c.root) && num(c.bass) && typeof c.quality === 'string') && a.sections.every((s) => num(s.start) && num(s.end))
    && !!a.drumAnalysis && Array.isArray(a.drumAnalysis.patterns) && Array.isArray(a.drumAnalysis.fills)
}
/** Downloads the file in a browser; the desktop app asks where to put it. */
export async function saveBlob(b: Blob, name: string) {
  if (desktop) { await saveFile(b, name); return }
  const u = URL.createObjectURL(b), a = document.createElement('a')
  a.href = u; a.download = name; document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(u), 60_000)
}
// eslint-disable-next-line no-control-regex
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'song'

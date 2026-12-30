import { canShare } from '../audio/shared'
import type { AudioMeta } from '../engine/types'
import type { PcmStereo } from '../engine/separation/demucs'
import { uid } from '../engine/dsp/util'
import { toPcm, type Decoded } from '../audio/decode'
import * as db from './db'
import { cancelJob, persistAudio, useJob } from './job'
import { useStudio } from './studio'
import type { Project, SourceMode } from './types'

export function overviewPeaks(l: Float32Array, r: Float32Array, n = 1600): number[] {
  const out: number[] = [], step = l.length / n
  for (let i = 0; i < n; i++) {
    let m = 0
    for (let j = Math.floor(i * step), e = Math.min(l.length, Math.floor((i + 1) * step)); j < e; j++) { const v = Math.max(Math.abs(l[j]), Math.abs(r[j])); if (v > m) m = v }
    out.push(+m.toFixed(3))
  }
  return out
}
/** Plain-language findings about the recording that affect the result. */
export function qualityNotes(m: AudioMeta): string[] {
  const out: string[] = []
  if (m.bandwidthHz && m.bandwidthHz < 14500) out.push(`There is little sound above ${(m.bandwidthHz / 1000).toFixed(0)} kHz, which suggests heavy compression. Hi-hats and cymbals may be missed.`)
  if (m.clippedSamples > m.duration * 40) out.push('The recording is clipped in places. Loud passages may show false notes.')
  if (m.rms < -35) out.push('The recording is very quiet. Soft notes may be missed.')
  if (m.sampleRate < 32000) out.push(`The file was recorded at ${(m.sampleRate / 1000).toFixed(1)} kHz, so high frequencies are missing.`)
  if (m.channels === 1) out.push('The recording is mono, which makes instruments harder to separate.')
  return out
}

export function newProject(d: Decoded, peaks: number[], source: SourceMode, quick = false): { project: Project; audio: Map<string, PcmStereo> } {
  const now = Date.now()
  return {
    project: { schema: 1, id: uid(), name: d.meta.title?.trim() || d.meta.fileName.replace(/\.[^.]+$/, ''), createdAt: now, updatedAt: now, source, quick, meta: d.meta, analysis: null, keyOverride: null, stemNames: quick ? { piano: 'All notes' } : {}, audioBytes: 0, overview: peaks },
    audio: new Map([['mix', toPcm(d.l, d.r, canShare)]]),
  }
}
export async function createProject(d: Decoded, peaks: number[], source: SourceMode, quick = false): Promise<string> {
  const { project, audio } = newProject(d, peaks, source, quick)
  await openProject(project, audio)
  return project.id
}
/** Put a project on screen and store it. The song stays usable for this session when storage fails. */
export async function openProject(project: Project, audio: Map<string, PcmStereo>) {
  if (useJob.getState().running) cancelJob()
  useJob.setState({ error: null, notes: [] })
  useStudio.getState().open(project, audio)
  try { await db.saveProject(project) } catch { useStudio.setState({ save: 'error' }); return }
  void navigator.storage?.persist?.().catch(() => false)
  if (audio.size) await persistAudio(project.id, [...audio])
}

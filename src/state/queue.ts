import { create } from 'zustand'
import { decodeFile, looksLikeAudio } from '../audio/decode'
import { STEMS } from '../engine/types'
import type { PcmStereo } from '../engine/separation/demucs'
import * as db from './db'
import { newProject, overviewPeaks } from './importSong'
import { Cancelled, Runner, namesFor, type RunEvent } from './runner'
import { useStudio } from './studio'

/** Songs analysed one after another without opening them. Results land in the library. */
export interface QueueItem { key: string; name: string; whole: boolean; state: 'waiting' | 'working' | 'done' | 'failed'; step: string; fraction: number; projectId?: string; error?: string }
export const useQueue = create<{ items: QueueItem[] }>()(() => ({ items: [] }))

const files = new Map<string, File>()
let current: { key: string; run: Runner } | null = null
let count = 0
const patch = (key: string, p: Partial<QueueItem>) => useQueue.setState((s) => ({ items: s.items.map((x) => (x.key === key ? { ...x, ...p } : x)) }))

/** Returns the names of files that are not audio. */
export function enqueue(list: Iterable<File>, whole = false): string[] {
  const refused: string[] = [], items: QueueItem[] = []
  for (const f of list) {
    if (!looksLikeAudio(f)) { refused.push(f.name); continue }
    const key = `q${count++}`
    files.set(key, f)
    items.push({ key, name: f.name.replace(/\.[^.]+$/, ''), whole, state: 'waiting', step: '', fraction: 0 })
  }
  useQueue.setState((s) => ({ items: [...s.items, ...items] }))
  void work()
  return refused
}
/** Takes a song out of the queue and stops it if it is being worked on. A finished song stays in the library. */
export function dequeue(key: string) {
  files.delete(key)
  useQueue.setState((s) => ({ items: s.items.filter((x) => x.key !== key) }))
  if (current?.key === key) current.run.cancel()
}
export const retry = (key: string) => { if (files.has(key)) { patch(key, { state: 'waiting', error: undefined, fraction: 0 }); void work() } }
export const clearFinished = () => useQueue.setState((s) => ({ items: s.items.filter((x) => { const keep = x.state !== 'done'; if (!keep) files.delete(x.key); return keep }) }))
export const queueBusy = () => useQueue.getState().items.some((x) => x.state === 'waiting' || x.state === 'working')

async function work() {
  if (current) return
  for (;;) {
    const item = useQueue.getState().items.find((x) => x.state === 'waiting')
    if (!item) return
    const run = new Runner((e) => show(item, e))
    current = { key: item.key, run }
    try { await one(item, run) } catch (e) {
      if (!(e instanceof Cancelled)) patch(item.key, { state: 'failed', step: '', error: e instanceof Error ? e.message : String(e) })
    }
    current = null
  }
}

/** Splitting takes about two thirds of the time; the analysis steps share the rest. */
const ORDER = ['rhythm', 'drums', 'bass', 'vocals', 'guitar', 'piano', 'other', 'classify', 'harmony', 'structure']
function show(item: QueueItem, e: RunEvent) {
  const from = item.whole ? 0 : 0.65
  if (e.type === 'download') patch(item.key, e.ends ? { step: 'Downloading the separation model', fraction: 0 } : {})
  else if (e.type === 'preparing') patch(item.key, { step: 'Getting ready to split' })
  else if (e.type === 'progress') patch(item.key, e.stage === 'separate' ? { step: 'Separating instruments', fraction: e.fraction * from } : { step: 'Reading the notes', fraction: from + ((ORDER.indexOf(e.stage) + e.fraction) / ORDER.length) * (1 - from) })
}

async function one(item: QueueItem, run: Runner) {
  const alive = () => { if (!useQueue.getState().items.some((x) => x.key === item.key)) throw new Cancelled() }
  patch(item.key, { state: 'working', step: 'Opening', fraction: 0 })
  // A retry continues with what was already stored.
  let project = item.projectId ? await db.loadProject(item.projectId) : undefined
  let audio: Map<string, PcmStereo>
  if (project) audio = await db.loadAudio(project.id, false)
  else {
    const d = await decodeFile(files.get(item.key)!)
    alive()
    ;({ project, audio } = newProject(d, overviewPeaks(d.l, d.r), 'mix', item.whole))
    await db.saveProject(project)
    await db.saveAudio(project.id, audio)
    patch(item.key, { projectId: project.id, name: project.name })
  }
  alive()
  let backend: string | undefined, model: string | undefined
  if (!item.whole && !STEMS.every((s) => audio.has(s))) {
    const res = await run.separate(project, audio.get('mix')!)
    for (const s of STEMS) audio.set(s, res.stems[s])
    if (!res.stored) await db.saveAudio(project.id, STEMS.map((s) => [s, res.stems[s]] as [string, PcmStereo]))
    backend = res.backend; model = res.model
  }
  alive()
  const analysis = await run.analyse(project, audio, item.whole)
  analysis.backend = backend; analysis.separationModel = model
  // The song may have been renamed or opened meanwhile.
  const open = useStudio.getState().project
  const now = open?.id === project.id ? open : (await db.loadProject(project.id)) ?? project
  const done = { ...now, ...namesFor(now, item.whole), analysis, updatedAt: Date.now(), audioBytes: [...audio.values()].reduce((n, t) => n + t.l.byteLength * 2, 0) }
  await db.saveProject(done)
  if (useStudio.getState().project?.id === project.id) useStudio.getState().open(done, audio)
  files.delete(item.key)
  patch(item.key, { state: 'done', step: '', fraction: 1 })
}

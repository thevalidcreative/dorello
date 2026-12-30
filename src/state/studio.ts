import { create } from 'zustand'
import type { Analysis, KeyInfo, Note, PitchedStemId, StemId } from '../engine/types'
import { STEMS } from '../engine/types'
import type { PcmStereo } from '../engine/separation/demucs'
import { bisect, clamp, midiToFreq, uid } from '../engine/dsp/util'
import { analyseDrums } from '../engine/drums/drums'
import { retimeRhythm } from '../engine/rhythm/retime'
import { player } from '../audio/player'
import { scheduler } from '../audio/synth'
import { useSettings } from './settings'
import type { ChannelState, Project } from './types'
import * as db from './db'

export type Tab = 'note' | 'theory' | 'practice' | 'export'
export interface View { t0: number; pps: number }
export type SaveState = 'saved' | 'saving' | 'error'

/** Audio buffers are large, so they stay outside the reactive state. */
export const session = { audio: new Map<string, PcmStereo>(), overviews: new Map<string, Float32Array>() }

const channels = (): Record<StemId, ChannelState> => Object.fromEntries(STEMS.map((s) => [s, { gain: 1, mute: false, solo: false, synth: false, both: false, synthGain: 0.8 }])) as Record<StemId, ChannelState>

export interface StudioState {
  project: Project | null
  stemsReady: boolean
  audioReady: boolean
  channels: Record<StemId, ChannelState>
  /** Hear the original recording instead of the separated stems. */
  original: boolean
  metronome: boolean
  view: View
  focus: StemId
  selection: ReadonlySet<string>
  tab: Tab
  snap: boolean
  undo: Note[][]
  redo: Note[][]
  save: SaveState
  open(p: Project, audio: Map<string, PcmStereo>): void
  close(): void
  setStems(stems: Record<StemId, PcmStereo>): void
  setAnalysis(a: Analysis): void
  patch(p: Partial<Pick<Project, 'name' | 'keyOverride' | 'stemNames' | 'audioBytes' | 'quick'>>): void
  channel(id: StemId, c: Partial<ChannelState>): void
  setOriginal(v: boolean): void
  setMetronome(v: boolean): void
  setView(v: Partial<View>): void
  setFocus(s: StemId): void
  select(ids: Iterable<string>, mode?: 'set' | 'toggle' | 'add'): void
  setTab(t: Tab): void
  setSnap(v: boolean): void
  /** Read the beat twice as fast or half as fast; bars stay where they are. */
  retime(factor: 2 | 0.5): void
  editNotes(ids: ReadonlySet<string>, f: (n: Note) => Note): void
  addNote(n: { stem: PitchedStemId; midi: number; start: number; end: number }): string
  removeNotes(ids: ReadonlySet<string>): void
  undoEdit(): void
  redoEdit(): void
  /** Store any change that is still waiting. */
  flush(): Promise<void>
}

let saveTimer = 0
let unsaved: Project | null = null
const HISTORY = 100

export const useStudio = create<StudioState>()((set, get) => {
  const write = async () => {
    clearTimeout(saveTimer)
    const p = unsaved
    unsaved = null
    if (!p) return
    let ok = true
    try { await db.saveProject({ ...p, updatedAt: Date.now() }) } catch { ok = false }
    // A newer change may be waiting; it reports its own result.
    if (!unsaved && get().project?.id === p.id) set({ save: ok ? 'saved' : 'error' })
  }
  /** Persist shortly after the last change, or right away for results that took long to compute. */
  const touch = (now = false) => {
    unsaved = get().project
    set({ save: 'saving' })
    clearTimeout(saveTimer)
    if (now) void write()
    else saveTimer = window.setTimeout(() => void write(), 400)
  }
  const setNotes = (notes: Note[], record = true) => {
    const p = get().project
    if (!p?.analysis) return
    const sorted = [...notes].sort((a, b) => a.start - b.start || a.midi - b.midi)
    set((s) => ({ project: { ...p, analysis: { ...p.analysis!, notes: sorted } }, ...(record ? { undo: [...s.undo.slice(-HISTORY), p.analysis!.notes], redo: [] } : {}) }))
    touch()
  }
  return {
    flush: write,
    project: null, stemsReady: false, audioReady: false, channels: channels(), original: true, metronome: false, view: { t0: 0, pps: 60 }, focus: 'bass',
    selection: new Set(), tab: 'theory', snap: false, undo: [], redo: [], save: 'saved',

    open(project, audio) {
      void write()
      session.audio = audio
      session.overviews.clear()
      const stemsReady = STEMS.some((s) => audio.has(s))
      const a = project.analysis
      set({
        project, stemsReady, audioReady: audio.size > 0, channels: channels(), original: !stemsReady && project.source === 'mix', selection: new Set(), undo: [], redo: [], save: 'saved', metronome: false,
        view: { t0: 0, pps: 60 }, tab: 'theory', focus: a ? defaultFocus(a) : 'bass',
      })
      // Without audio (imported analysis) the transcription itself is the only thing to hear.
      if (!audio.size && a) set((s) => ({ channels: Object.fromEntries(STEMS.map((id) => [id, { ...s.channels[id], synth: true }])) as Record<StemId, ChannelState> }))
      player.load(audio, project.meta.duration)
    },
    close() { void write(); player.unload(); session.audio = new Map(); session.overviews.clear(); set({ project: null, stemsReady: false, audioReady: false, selection: new Set(), undo: [], redo: [] }) },
    setStems(stems) {
      const p = get().project
      if (!p) return
      for (const id of STEMS) { session.audio.set(id, stems[id]); session.overviews.delete(id) }
      const at = player.position, was = player.playing
      player.load(session.audio, p.meta.duration)
      if (!was) player.seek(at)
      set({ stemsReady: true, original: false })
    },
    setAnalysis(analysis) {
      const p = get().project
      if (!p) return
      set({ project: { ...p, analysis }, focus: defaultFocus(analysis), selection: new Set(), undo: [], redo: [] })
      touch(true)
    },
    patch(x) { const p = get().project; if (p) { set({ project: { ...p, ...x } }); touch() } },
    channel(id, c) { set((s) => ({ channels: { ...s.channels, [id]: { ...s.channels[id], ...c } } })) },
    setOriginal(original) { set({ original }) },
    setMetronome(metronome) { set({ metronome }) },
    setView(v) {
      set((s) => {
        const d = s.project?.meta.duration ?? 60
        const pps = clamp(v.pps ?? s.view.pps, 2, 900)
        return { view: { pps, t0: clamp(v.t0 ?? s.view.t0, 0, Math.max(0, d - 1)) } }
      })
    },
    setFocus(focus) { set({ focus, selection: new Set() }) },
    select(ids, mode = 'set') {
      set((s) => {
        const next = new Set(mode === 'set' ? [] : s.selection)
        for (const i of ids) if (mode === 'toggle' && next.has(i)) next.delete(i); else next.add(i)
        return { selection: next, ...(next.size ? { tab: 'note' as Tab } : {}) }
      })
    },
    setTab(tab) { set({ tab }) },
    setSnap(snap) { set({ snap }) },
    retime(factor) {
      const p = get().project, a = p?.analysis
      if (!p || !a) return
      const rhythm = retimeRhythm(a.rhythm, factor)
      if (rhythm === a.rhythm) return
      set({ project: { ...p, analysis: { ...a, rhythm, drumAnalysis: analyseDrums(a.drums, rhythm) } } })
      touch()
    },
    editNotes(ids, f) { const n = get().project?.analysis?.notes; if (n) setNotes(n.map((x) => (ids.has(x.id) ? { ...f(x), id: x.id, edited: true } : x))) },
    addNote(n) {
      const id = uid()
      const notes = get().project?.analysis?.notes ?? []
      setNotes([...notes, { ...n, id, freq: midiToFreq(n.midi), cents: 0, velocity: 90, confidence: 1, edited: true }])
      return id
    },
    removeNotes(ids) { const n = get().project?.analysis?.notes; if (n) { setNotes(n.filter((x) => !ids.has(x.id))); set({ selection: new Set() }) } },
    undoEdit() { const s = get(), prev = s.undo.at(-1), cur = s.project?.analysis?.notes; if (prev && cur) { setNotes(prev, false); set({ undo: s.undo.slice(0, -1), redo: [...s.redo, cur] }) } },
    redoEdit() { const s = get(), next = s.redo.at(-1), cur = s.project?.analysis?.notes; if (next && cur) { setNotes(next, false); set({ redo: s.redo.slice(0, -1), undo: [...s.undo, cur] }) } },
  }
})

function defaultFocus(a: Analysis): StemId {
  for (const s of ['bass', 'piano', 'guitar', 'vocals', 'other'] as const) if (a.notes.some((n) => n.stem === s)) return s
  return a.drums.length ? 'drums' : 'bass'
}

/** The key in force at a moment: the user's override, else the local region, else the global key. */
export function keyAtFn(p: Project | null, follow: boolean): (t: number) => KeyInfo {
  const fallback: KeyInfo = { tonic: 0, mode: 'major' }
  if (!p) return () => fallback
  if (p.keyOverride) { const k = p.keyOverride; return () => k }
  const key = p.analysis?.key
  if (!key) return () => fallback
  if (!follow || key.regions.length < 2) return () => key.best
  const starts = key.regions.map((r) => r.start)
  return (t) => key.regions[Math.max(0, bisect(starts, t + 0.02))]
}

/** Mixer state to per-track levels. Solo wins over mute; the original replaces all stems. */
export function levels(s: Pick<StudioState, 'channels' | 'original' | 'stemsReady' | 'project'>): Record<string, number> {
  const src = s.project?.source
  const hidden = (c: ChannelState) => c.synth && !c.both
  if (src && src !== 'mix') { const c = s.channels[src]; return { mix: s.original ? 1 : hidden(c) || c.mute ? 0 : c.gain } }
  // Without separated stems the recording can only be heard whole, or replaced by the notes.
  if (!s.stemsReady) return { mix: STEMS.some((id) => hidden(s.channels[id])) ? 0 : 1 }
  const out: Record<string, number> = { mix: s.original ? 1 : 0 }
  const solo = STEMS.some((id) => s.channels[id].solo)
  for (const id of STEMS) { const c = s.channels[id]; out[id] = out.mix || hidden(c) || (solo ? !c.solo : c.mute) ? 0 : c.gain }
  return out
}
const audible = (s: StudioState, id: StemId) => {
  const c = s.channels[id]
  if (s.original && (s.stemsReady || s.project?.source !== 'mix')) return false
  return c.synth && (STEMS.some((x) => s.channels[x].solo) ? c.solo : !c.mute)
}

let started = false
/** Connect the mixer and the note scheduler to the transport once. */
export function wireAudio() {
  if (started) return
  started = true
  const push = () => player.setLevels(levels(useStudio.getState()))
  let prev = useStudio.getState()
  useStudio.subscribe((s) => { if (s.channels !== prev.channels || s.original !== prev.original || s.stemsReady !== prev.stemsReady || s.project?.id !== prev.project?.id) push(); prev = s })
  push()
  let cacheKey: Note[] | null = null
  let byStem = new Map<StemId, Note[]>()
  scheduler.attach({
    parts() {
      const s = useStudio.getState(), notes = s.project?.analysis?.notes
      if (!notes) return []
      if (cacheKey !== notes) { cacheKey = notes; byStem = new Map(); for (const n of notes) { const l = byStem.get(n.stem); if (l) l.push(n); else byStem.set(n.stem, [n]) } }
      const presets = useSettings.getState().presets
      return STEMS.filter((id) => id !== 'drums' && audible(s, id)).map((id) => ({ preset: presets[id as PitchedStemId], gain: s.channels[id].synthGain * s.channels[id].gain, notes: byStem.get(id) ?? [] }))
    },
    hits() { const s = useStudio.getState(); return audible(s, 'drums') && s.project?.analysis ? { gain: s.channels.drums.synthGain * s.channels.drums.gain, hits: s.project.analysis.drums } : null },
    clicks() { const s = useStudio.getState(); return s.metronome && s.project?.analysis ? s.project.analysis.rhythm.beats.map((b) => ({ time: b.time, accent: b.beat === 1 })) : null },
  })
}

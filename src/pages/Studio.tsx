import { canShare } from '../audio/shared'
import clsx from 'clsx'
import { PanelRight, Redo2, RefreshCw, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { STEMS, type StemId } from '../engine/types'
import { bisect, midiToFreq } from '../engine/dsp/util'
import type { Sensitivity } from '../engine/pipeline'
import { keyName } from '../engine/theory/solfege'
import { player } from '../audio/player'
import { desktop } from '../platform/desktop'
import * as db from '../state/db'
import { cancelJob, startJob, useJob } from '../state/job'
import { useSettings } from '../state/settings'
import { useStudio, wireAudio, type Tab } from '../state/studio'
import { Button, Check, IconButton, Notice, Segmented } from '../ui/controls'
import { useFrame } from '../ui/canvas'
import { JobPanel } from '../ui/JobPanel'
import { DrumLane, Ruler, StructureLane, WaveLane } from '../ui/lanes'
import { Overview } from '../ui/Overview'
import { PianoRoll } from '../ui/PianoRoll'
import { StemHeader } from '../ui/StemHeader'
import { Transport } from '../ui/Transport'
import { ExportTab } from '../ui/tabs/ExportTab'
import { NoteTab } from '../ui/tabs/NoteTab'
import { PracticeTab } from '../ui/tabs/PracticeTab'
import { TheoryTab } from '../ui/tabs/TheoryTab'
import { STEM_NAME, time } from '../ui/theme'
import { Logo } from '../ui/Shell'

export default function Studio() {
  const { id } = useParams()
  const open = useStudio((s) => s.project?.id === id)
  const [state, setState] = useState<'loading' | 'missing' | { error: string }>('loading')
  useEffect(() => { wireAudio(); return () => player.pause() }, [])
  useEffect(() => {
    if (open || !id) return
    let live = true
    setState('loading')
    void (async () => {
      try {
        const p = await db.loadProject(id)
        if (!live) return
        if (!p) { setState('missing'); return }
        const audio = await db.loadAudio(id, canShare)
        if (!live) return
        if (useJob.getState().running) cancelJob()
        useJob.setState({ error: null })
        useStudio.getState().open(p, audio)
      } catch (e) { if (live) setState({ error: e instanceof Error ? e.message : String(e) }) }
    })()
    return () => { live = false }
  }, [id, open])
  if (open) return <Workspace />
  return (
    <main className="flex h-full items-center justify-center p-6">
      {state === 'loading' ? <p className="text-dim" role="status">Opening project</p> : (
        <div className="max-w-sm"><h1 className="mb-2 text-[20px] font-bold">{state === 'missing' ? desktop ? 'This song is not in your library' : 'This project is not in this browser' : 'The project could not be opened'}</h1>
          <p className="mb-4 text-dim">{state === 'missing' ? 'Projects are stored on the device that made them. Use a project file to move one between devices.' : state.error}</p>
          <Link to="/library" className="inline-flex h-8 items-center rounded-[5px] bg-text px-3 font-medium text-bg hover:bg-white">Go to the library</Link></div>
      )}
    </main>
  )
}

const TABS: { id: Tab; label: string }[] = [{ id: 'theory', label: 'Theory' }, { id: 'note', label: 'Note' }, { id: 'practice', label: 'Practice' }, { id: 'export', label: 'Export' }]

function Workspace() {
  const p = useStudio((s) => s.project)!
  const { focus, tab, setTab, setView } = useStudio()
  const running = useJob((s) => s.running && s.projectId === p.id)
  const [side, setSide] = useState(false)
  const [again, setAgain] = useState(false)
  const stack = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), lane = useRef<HTMLDivElement>(null)
  const width = useCallback(() => lane.current?.clientWidth || 800, [])
  const a = p.analysis
  const inside = useRef(true)
  useKeys(width)

  // One playhead for every timeline. The view turns the page when the playhead leaves it.
  useFrame(() => {
    if (!head.current || !stack.current) return
    const { view } = useStudio.getState(), w = width(), x = (player.position - view.t0) * view.pps
    const vis = x >= -1 && x <= w
    if (!vis && inside.current && player.playing) { inside.current = true; setView({ t0: player.position - (w * 0.08) / view.pps }); return }
    inside.current = vis
    head.current.style.display = vis ? '' : 'none'
    head.current.style.transform = `translateX(${x}px)`
  })
  useEffect(() => { document.title = `${p.name} – Dorello`; return () => { document.title = 'Dorello' } }, [p.name])
  useEffect(() => {
    const f = (e: BeforeUnloadEvent) => { if (useJob.getState().running || useStudio.getState().save === 'saving') e.preventDefault() }
    addEventListener('beforeunload', f)
    return () => removeEventListener('beforeunload', f)
  }, [])
  // The overview's frame must start at a sensible size, whatever the screen.
  useEffect(() => { setView({ pps: Math.max(24, Math.min(90, width() / 14)) }) }, [p.id, setView, width])

  const tracks: StemId[] = p.source !== 'mix' ? [p.source] : p.quick ? ['drums', 'piano'] : [...STEMS]
  return (
    <div className="flex h-dvh flex-col [--gutter:112px] sm:[--gutter:216px]">
      <Header p={p.name} onSide={() => setSide(!side)} side={side} onAgain={() => setAgain(true)} running={running} />
      <Overview peaks={p.overview} duration={p.meta.duration} width={width} />
      <div className="relative flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <div ref={stack} className="relative flex min-h-0 flex-1 flex-col">
            <div className="flex border-y border-line"><div className="tight flex w-(--gutter) shrink-0 items-center border-r border-line bg-panel px-3 text-faint">Bar</div><div ref={lane} className="min-w-0 flex-1"><Ruler /></div></div>
            {a && <div className="flex border-b border-line"><div className="tight flex w-(--gutter) shrink-0 flex-col justify-around border-r border-line bg-panel px-3 text-faint"><span>Sections</span><span>Chords</span></div><div className="min-w-0 flex-1"><StructureLane /></div></div>}
            <div className="max-h-[45%] shrink-0 overflow-y-auto">
              {tracks.map((s) => <div key={s} className="flex h-[46px] border-b border-line/70 [@media(max-height:800px)]:h-9"><div className="w-(--gutter) shrink-0"><StemHeader stem={s} /></div><div className="min-w-0 flex-1"><WaveLane stem={s} /></div></div>)}
            </div>
            {running || !a ? <JobPanel /> : (
              <>
                <EditorBar />
                {focus === 'drums' ? <DrumLane /> : <PianoRoll key={focus} stem={focus} />}
              </>
            )}
            {!(running || !a) && <div className="pointer-events-none absolute inset-y-0 right-0 left-(--gutter) overflow-hidden"><div ref={head} className="absolute inset-y-0 left-0 w-px bg-white" /></div>}
          </div>
        </main>
        {a && !running && (
          <aside className={clsx('w-[312px] shrink-0 flex-col border-l border-line bg-panel max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:shadow-2xl max-sm:w-full', side ? 'flex' : 'hidden lg:flex')} aria-label="Details">
            <div className="flex border-b border-line px-2 pt-1" role="tablist">
              {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={clsx('-mb-px flex-1 border-b-2 px-1 py-2 font-medium', tab === t.id ? 'border-text' : 'border-transparent text-dim hover:text-text')}>{t.label}</button>)}
              <IconButton label="Close details" className="lg:hidden" onClick={() => setSide(false)}><X size={16} /></IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel">
              {!!a.warnings.length && <details className="border-b border-line px-4 py-2.5"><summary className="cursor-pointer text-warn">{a.warnings.length} {a.warnings.length === 1 ? 'thing' : 'things'} to know about this analysis</summary><ul className="mt-2 grid gap-1.5 text-dim">{a.warnings.map((w) => <li key={w}>{w}</li>)}</ul></details>}
              {tab === 'theory' && <TheoryTab />}{tab === 'note' && <NoteTab />}{tab === 'practice' && <PracticeTab />}{tab === 'export' && <ExportTab />}
            </div>
          </aside>
        )}
      </div>
      <Transport width={width} />
      {again && <AnalyseAgain onClose={() => setAgain(false)} />}
    </div>
  )
}

function Header({ p, onSide, side, onAgain, running }: { p: string; onSide: () => void; side: boolean; onAgain: () => void; running: boolean }) {
  const { undo, redo, save, undoEdit, redoEdit, patch, project, audioReady } = useStudio()
  const a = project?.analysis
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
      <Logo compact />
      <input key={p} defaultValue={p} aria-label="Project name" maxLength={200} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== p) patch({ name: v }); else e.target.value = p }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur() }}
        className="h-7 min-w-0 flex-1 truncate rounded-[4px] border border-transparent bg-transparent px-1.5 font-semibold hover:border-line focus:border-line sm:max-w-72" />
      {a && <p className="num min-w-0 truncate text-dim max-md:hidden">{keyName(project!.keyOverride ?? a.key.best)}, {a.rhythm.beats.length > 1 ? `${Math.round(a.rhythm.bpm)} BPM, ${a.rhythm.beatsPerBar}/${a.rhythm.beatUnit}, ` : ''}{time(project!.meta.duration)}</p>}
      <span className="flex-1 max-sm:hidden" />
      <span className={clsx('text-faint max-sm:hidden', save === 'error' && 'text-bad!')} role="status">{save === 'saving' ? 'Saving' : save === 'error' ? 'Not saved: browser storage is unavailable' : 'Saved'}</span>
      <div className="flex">
        <IconButton label="Undo" disabled={!undo.length} onClick={undoEdit}><Undo2 size={16} /></IconButton>
        <IconButton label="Redo" disabled={!redo.length} onClick={redoEdit}><Redo2 size={16} /></IconButton>
        <IconButton label="Analyse again" disabled={!audioReady || running || !a} onClick={onAgain}><RefreshCw size={15} /></IconButton>
        {a && <IconButton label="Details" active={side} className="lg:hidden" onClick={onSide}><PanelRight size={16} /></IconButton>}
      </div>
      <nav className="flex gap-3 text-dim max-sm:hidden"><Link className="hover:text-text" to="/library">Library</Link><Link className="hover:text-text" to="/settings">Settings</Link></nav>
    </header>
  )
}

function EditorBar() {
  const focus = useStudio((s) => s.focus)
  const names = useStudio((s) => s.project!.stemNames)
  const { snap, setSnap, patch } = useStudio()
  const { noteLabel, colorBy, set } = useSettings()
  return (
    <div className="flex h-10 shrink-0 items-center gap-3 overflow-x-auto [&>*]:shrink-0 border-b border-line bg-panel px-3">
      <input key={focus + (names[focus] ?? '')} aria-label="Part name" title="Rename this part" defaultValue={names[focus] ?? STEM_NAME[focus]} maxLength={40} className="h-7 w-32 shrink-0 rounded-[4px] border border-transparent bg-transparent px-1.5 font-semibold hover:border-line focus:border-line"
        onBlur={(e) => { const v = e.target.value.trim(); if (v !== (names[focus] ?? STEM_NAME[focus])) patch({ stemNames: { ...names, [focus]: v || undefined } }) }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      <span className="flex-1" />
      {focus !== 'drums' && <>
        <span className="shrink-0 whitespace-nowrap"><Check label="Snap to 16ths" checked={snap} onChange={setSnap} /></span>
        <Segmented label="Note labels" value={noteLabel} onChange={(v) => set({ noteLabel: v })} options={[{ value: 'solfege', label: 'Do Re Mi' }, { value: 'name', label: 'C D E' }, { value: 'both', label: 'Both' }]} />
        <Segmented label="Note colours" value={colorBy} onChange={(v) => set({ colorBy: v })} options={[{ value: 'stem', label: 'One colour' }, { value: 'degree', label: 'By degree' }]} />
      </>}
    </div>
  )
}

function AnalyseAgain({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const { sensitivity, set } = useSettings()
  const p = useStudio((s) => s.project)!
  const stems = useStudio((s) => s.stemsReady)
  const [sep, setSep] = useState(false)
  const edits = p.analysis?.notes.filter((n) => n.edited).length ?? 0
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="again" className="m-auto w-[26rem] max-w-[calc(100vw-2rem)] rounded-[8px] border border-line bg-panel p-5 text-text backdrop:bg-black/60">
      <h2 id="again" className="mb-3 text-[17px] font-bold">Analyse again</h2>
      <p className="mb-1.5 text-dim">How readily should notes be reported?</p>
      <Segmented label="Sensitivity" className="w-full" value={sensitivity} onChange={(v: Sensitivity) => set({ sensitivity: v })} options={[{ value: 'strict', label: 'Only clear notes' }, { value: 'balanced', label: 'Balanced' }, { value: 'sensitive', label: 'Quiet notes too' }]} />
      {p.source === 'mix' && (stems || p.quick) && <div className="mt-3"><Check label={p.quick ? 'Split it into instruments (slower, needs more memory)' : 'Also separate the instruments again (slower)'} checked={sep} onChange={setSep} /></div>}
      {!!edits && <div className="mt-3"><Notice>This replaces {edits} {edits === 1 ? 'note' : 'notes'} you corrected.</Notice></div>}
      <div className="mt-5 flex justify-end gap-2"><Button variant="quiet" onClick={() => ref.current?.close()}>Cancel</Button><Button variant="primary" onClick={() => { ref.current?.close(); void startJob({ reseparate: sep }) }}>Analyse</Button></div>
    </dialog>
  )
}

function useKeys(width: () => number) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el.closest('input:not([type=checkbox]):not([type=range]), select, textarea, dialog')) return
      const s = useStudio.getState(), a = s.project?.analysis, mod = e.ctrlKey || e.metaKey
      const beats = a?.rhythm.beats.map((b) => b.time) ?? []
      const seek = (d: number) => { const i = bisect(beats, player.position + (d > 0 ? 0.02 : -0.05)); player.seek(beats.length > 1 ? beats[Math.max(0, Math.min(beats.length - 1, d > 0 ? i + 1 : i))] : player.position + d) }
      const shift = (d: number) => { if (a && [...a.notes].every((n) => !s.selection.has(n.id) || (n.midi + d >= 0 && n.midi + d <= 127))) s.editNotes(s.selection, (n) => ({ ...n, midi: n.midi + d, freq: midiToFreq(n.midi + d) * 2 ** (n.cents / 1200) })) }
      const c = s.channels[s.focus]
      const k = e.key.toLowerCase()
      if (mod && k === 'z') { if (e.shiftKey) s.redoEdit(); else s.undoEdit() }
      else if (mod && k === 'y') s.redoEdit()
      else if (mod && k === 'a' && a) s.select(a.notes.filter((n) => n.stem === s.focus).map((n) => n.id))
      else if (mod || e.altKey) return
      else if (e.key === ' ') { if (el.closest('button, a, summary') && el.matches(':focus-visible')) return; player.toggle() }
      else if (e.key === 'ArrowLeft') seek(-1)
      else if (e.key === 'ArrowRight') seek(1)
      else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && s.selection.size) shift((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1))
      else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selection.size) s.removeNotes(s.selection)
      else if (e.key === 'Escape') { if (s.selection.size) s.select([]); else player.setLoop(null) }
      else if (e.key === 'Home') player.seek(0)
      else if (k === 'm') s.channel(s.focus, { mute: !c.mute })
      else if (k === 's') s.channel(s.focus, { solo: !c.solo })
      else if (k === '+' || k === '=' || k === '-') { const w = width(), mid = s.view.t0 + w / 2 / s.view.pps, pps = Math.max(2, Math.min(900, s.view.pps * (k === '-' ? 1 / 1.5 : 1.5))); s.setView({ pps, t0: mid - w / 2 / pps }) }
      else return
      e.preventDefault()
    }
    // After a mouse click, Space should play rather than press the same button again.
    const release = (e: MouseEvent) => { const b = document.activeElement; if (e.detail > 0 && b instanceof HTMLButtonElement && !b.closest('dialog')) b.blur() }
    addEventListener('keydown', on); addEventListener('click', release)
    return () => { removeEventListener('keydown', on); removeEventListener('click', release) }
  }, [width])
}

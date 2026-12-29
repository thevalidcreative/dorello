import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Play, Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import type { Note, NoteFlag } from '../../engine/types'
import { identifyChord, chordName, inversion } from '../../engine/theory/chords'
import { barPosition } from '../../engine/io/exporters'
import { midiToFreq, clamp } from '../../engine/dsp/util'
import { inKey, noteName, scaleDegree, solfege } from '../../engine/theory/solfege'
import { audition } from '../../audio/synth'
import { player } from '../../audio/player'
import { useSettings } from '../../state/settings'
import { useStudio } from '../../state/studio'
import { Bar, Button, IconButton, Panel, Row } from '../controls'
import { useCanvas } from '../canvas'
import { useKeyAt } from '../hooks'
import { C, STEM_COLOR, STEM_NAME, pct, time } from '../theme'

const FLAG: Record<NoteFlag, string> = { octave: 'Octave is uncertain', weak: 'Weak evidence', short: 'Very short', detuned: 'Between two pitches' }

export function NoteTab() {
  const project = useStudio((s) => s.project)!
  const selection = useStudio((s) => s.selection)
  const focus = useStudio((s) => s.focus)
  const { select, editNotes, removeNotes, setView } = useStudio.getState()
  const { solfege: sol, presets } = useSettings()
  const keyAt = useKeyAt()
  const a = project.analysis!
  const part = useMemo(() => a.notes.filter((n) => n.stem === focus), [a.notes, focus])
  const chosen = useMemo(() => a.notes.filter((n) => selection.has(n.id)), [a.notes, selection])
  const flagged = useMemo(() => part.filter((n) => n.flags?.length && !n.edited), [part])
  const preset = focus === 'drums' ? 'piano' : presets[focus]
  const goto = (n: Note) => {
    select([n.id])
    const { view } = useStudio.getState()
    if (n.start < view.t0 || n.start > view.t0 + 400 / view.pps) setView({ t0: n.start - 120 / view.pps })
    if (!player.playing) player.seek(n.start)
    void audition([{ ...n, start: 0, end: Math.min(1.5, n.end - n.start) }], preset).catch(() => {})
  }
  const step = (d: number) => {
    if (!part.length) return
    const cur = chosen[0] ? part.findIndex((n) => n.id === chosen[0].id) : part.findIndex((n) => n.start >= player.position) - (d > 0 ? 1 : 0)
    goto(part[clamp(cur + d, 0, part.length - 1)])
  }
  const shift = (d: number) => {
    if (chosen.some((n) => n.midi + d < 0 || n.midi + d > 127)) return
    editNotes(selection, (n) => ({ ...n, midi: n.midi + d, freq: midiToFreq(n.midi + d) * 2 ** (n.cents / 1200) }))
    void audition(chosen.slice(0, 1).map((n) => ({ ...n, midi: n.midi + d, start: 0, end: 0.4 })), preset).catch(() => {})
  }
  if (focus === 'drums') return <p className="px-4 py-6 text-dim">Pick a pitched part to inspect its notes. Drum patterns and fills are in the Theory tab.</p>

  const n = chosen.length === 1 ? chosen[0] : null
  const chord = chosen.length > 2 ? identifyChord(chosen.map((x) => x.midi)) : null
  return (
    <>
      <Panel title={n ? 'Selected note' : chosen.length ? `${chosen.length} notes selected` : 'No note selected'}
        aside={<span className="flex"><IconButton label="Previous note" disabled={!part.length} onClick={() => step(-1)}><ChevronLeft size={16} /></IconButton><IconButton label="Next note" disabled={!part.length} onClick={() => step(1)}><ChevronRight size={16} /></IconButton></span>}>
        {!chosen.length && <p className="text-dim">Click a note in the roll, or step through {STEM_NAME[focus].toLowerCase()} with the arrows.</p>}
        {n && <Details n={n} />}
        {chosen.length > 1 && (
          <dl>
            <Row k="From">{time(Math.min(...chosen.map((x) => x.start)), true)}</Row>
            <Row k="To">{time(Math.max(...chosen.map((x) => x.end)), true)}</Row>
            <Row k="Notes">{chosen.slice(0, 12).map((x) => solfege(x.midi, keyAt(x.start), sol)).join(' ')}{chosen.length > 12 && ' …'}</Row>
            {chord && <Row k="As a chord">{chordName(chord, keyAt(chosen[0].start))}, {inversion(chord)}</Row>}
          </dl>
        )}
        {!!chosen.length && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Button onClick={() => void audition(chosen, preset).catch(() => {})}><Play size={14} />Hear</Button>
            <Button onClick={() => shift(1)} aria-label="Up a semitone"><ChevronUp size={14} />Semitone</Button>
            <Button onClick={() => shift(-1)} aria-label="Down a semitone"><ChevronDown size={14} />Semitone</Button>
            <Button onClick={() => shift(12)}>Octave up</Button>
            <Button onClick={() => shift(-12)}>Octave down</Button>
            <Button variant="danger" onClick={() => removeNotes(selection)}><Trash2 size={14} />Delete</Button>
          </div>
        )}
      </Panel>
      <Panel title="Notes to check" aside={<span className="num text-faint">{flagged.length}</span>}>
        {flagged.length ? (
          <>
            <p className="mb-2 text-dim">The analysis is unsure about these. Listen, then fix, delete or confirm each one.</p>
            <ul className="max-h-72 overflow-y-auto">
              {flagged.slice(0, 200).map((x) => (
                <li key={x.id} className="flex items-center gap-1 border-t border-line/60">
                  <button type="button" onClick={() => goto(x)} className={`flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left hover:text-white ${selection.has(x.id) ? 'text-white' : ''}`}>
                    <span className="num w-12 text-faint">{time(x.start)}</span><span className="w-9 font-semibold">{noteName(x.midi, keyAt(x.start))}</span>
                    <span className="tight min-w-0 flex-1 truncate text-dim">{x.flags!.map((f) => FLAG[f]).join(', ')}</span>
                  </button>
                  <Button variant="quiet" className="h-7 px-2" onClick={() => editNotes(new Set([x.id]), (y) => y)}>Confirm</Button>
                </li>
              ))}
            </ul>
          </>
        ) : <p className="text-dim">Nothing is waiting for a check in this part.</p>}
      </Panel>
    </>
  )
}

function Details({ n }: { n: Note }) {
  const a = useStudio((s) => s.project!.analysis!)
  const sol = useSettings((s) => s.solfege)
  const { editNotes } = useStudio.getState()
  const keyAt = useKeyAt()
  const k = keyAt(n.start)
  const idx = useMemo(() => a.notes.filter((x) => x.stem === n.stem).find((x) => x.start > n.start + 0.02), [a.notes, n])
  const set = (p: Partial<Note>) => { const m = { ...n, ...p }; if (m.end - m.start >= 0.03 && m.start >= 0) editNotes(new Set([n.id]), (x) => ({ ...x, ...p })) }
  const field = 'num h-7 w-20 rounded-[4px] border border-line bg-bg px-1.5 text-right'
  return (
    <>
      <div className="mb-3 flex items-baseline gap-3">
        <span className="text-[30px] leading-none font-bold" style={{ color: STEM_COLOR[n.stem] }}>{solfege(n.midi, k, sol, idx ? Math.sign(idx.midi - n.midi) : 0)}</span>
        <span className="text-[20px] leading-none font-semibold">{noteName(n.midi, k)}</span>
        <span className="text-dim">degree {scaleDegree(n.midi, k)}{inKey(n.midi, k) ? '' : ', outside the key'}</span>
      </div>
      <dl>
        <Row k="Instrument">{STEM_NAME[n.stem]}</Row>
        <Row k="MIDI number">{n.midi}</Row>
        <Row k="Frequency">{n.freq.toFixed(1)} Hz ({n.cents >= 0 ? '+' : ''}{Math.round(n.cents)} cents)</Row>
        <Row k="Start (s)"><Num key={`s${n.id}${n.start}`} v={n.start} label="Start in seconds" className={field} onCommit={(start) => set({ start })} /></Row>
        <Row k="End (s)"><Num key={`e${n.id}${n.end}`} v={n.end} label="End in seconds" className={field} onCommit={(end) => set({ end })} /></Row>
        <Row k="Duration">{(n.end - n.start).toFixed(3)} s</Row>
        <Row k="Bar.beat">{barPosition(n.start, a.rhythm.beats) || '–'}</Row>
        <Row k="Velocity">{n.velocity}</Row>
        <Row k="Confidence">{n.edited ? 'Confirmed by you' : pct(n.confidence)}</Row>
        {!!n.articulations?.length && <Row k="Technique">{n.articulations.join(', ')}</Row>}
      </dl>
      {!n.edited && <div className="mt-1"><Bar value={n.confidence} label="Confidence" /></div>}
      {!n.edited && !!n.flags?.length && <p className="mt-2 text-warn">{n.flags.map((f) => FLAG[f]).join('. ')}.</p>}
      {n.contour && n.contour.cents.length > 3 && <Contour n={n} />}
    </>
  )
}
function Num({ v, label, className, onCommit }: { v: number; label: string; className: string; onCommit: (v: number) => void }) {
  return <input type="number" step={0.01} min={0} defaultValue={v.toFixed(3)} aria-label={label} className={className} onBlur={(e) => { const x = +e.target.value; if (Number.isFinite(x) && Math.abs(x - v) > 0.0005) onCommit(x) }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}
function Contour({ n }: { n: Note }) {
  const c = n.contour!.cents
  const lim = Math.max(60, ...c.map(Math.abs)) * 1.1
  const ref = useCanvas((g, w, h) => {
    const y = (v: number) => h / 2 - (v / lim) * (h / 2 - 2)
    for (const s of [-100, 0, 100]) if (Math.abs(s) < lim) { g.fillStyle = s ? C.line : '#4a4f55'; g.fillRect(0, Math.round(y(s)), w, 1) }
    g.strokeStyle = STEM_COLOR[n.stem]; g.lineWidth = 1.75; g.beginPath()
    c.forEach((v, i) => { const x = (i / (c.length - 1)) * w; if (i) g.lineTo(x, y(v)); else g.moveTo(x, y(v)) })
    g.stroke()
  })
  return <figure className="mt-3"><canvas ref={ref} className="h-16 w-full rounded-[4px] bg-bg" role="img" aria-label="Measured pitch over the length of the note" /><figcaption className="mt-1 text-faint">Measured pitch. Lines mark semitones.</figcaption></figure>
}

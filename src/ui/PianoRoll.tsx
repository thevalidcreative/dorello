import { useEffect, useMemo, useRef, useState } from 'react'
import type { Note, PitchedStemId, StemId } from '../engine/types'
import { doPitchClass, inKey, noteName, solfege } from '../engine/theory/solfege'
import { clamp } from '../engine/dsp/util'
import { audition } from '../audio/synth'
import { player } from '../audio/player'
import { useSettings } from '../state/settings'
import { useStudio } from '../state/studio'
import { useCanvas, useFrame, useTimelineWheel } from './canvas'
import { snapTime, useKeyAt } from './hooks'
import { C, FONT, STEM_COLOR, degreeColor } from './theme'

const BLACK = new Set([1, 3, 6, 8, 10])
type Drag =
  | { kind: 'move' | 'start' | 'end'; x: number; y: number; dt: number; dm: number; moved: boolean; note: Note }
  | { kind: 'marquee'; x: number; y: number; x2: number; y2: number; add: boolean }

export function PianoRoll({ stem }: { stem: PitchedStemId }) {
  const project = useStudio((s) => s.project)!
  const view = useStudio((s) => s.view)
  const selection = useStudio((s) => s.selection)
  const { solfege: sol, noteLabel, colorBy, presets } = useSettings()
  const keyAt = useKeyAt()
  const all = project.analysis!.notes
  const notes = useMemo(() => all.filter((n) => n.stem === stem), [all, stem])
  const names = useMemo(() => {
    const m = new Map<string, { name: string; sol: string }>()
    notes.forEach((n, i) => { const k = keyAt(n.start), q = notes[i + 1]; m.set(n.id, { name: noteName(n.midi, k), sol: solfege(n.midi, k, sol, q ? Math.sign(q.midi - n.midi) : 0) }) })
    return m
  }, [notes, keyAt, sol])

  const box = useRef<HTMLDivElement>(null)
  const [row, setRow] = useState(16)
  const [top, setTop] = useState(72)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [cursor, setCursor] = useState('default')
  const [height, setHeight] = useState(300)
  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Fit the part vertically when it changes.
  const fitKey = `${project.id}/${stem}/${!!notes.length}`
  const fitted = useRef('')
  useEffect(() => {
    const h = box.current!.clientHeight
    if (fitted.current === fitKey || !h) return
    fitted.current = fitKey
    const ms = notes.map((n) => n.midi).sort((a, b) => a - b)
    const lo = ms[Math.floor(ms.length * 0.02)] ?? (stem === 'bass' ? 28 : 55), hi = ms[Math.floor(ms.length * 0.98)] ?? (stem === 'bass' ? 52 : 79)
    const r = clamp(Math.floor(h / (hi - lo + 5)), 12, 24)
    setRow(r)
    setTop(Math.min(120, (hi + lo) / 2 + h / r / 2))
  }, [fitKey, notes, stem, height])

  const Y = (m: number) => (top - m) * row
  const X = (t: number) => (t - view.t0) * view.pps
  useTimelineWheel(box, (dy) => setTop((t) => clamp(t - dy / row / 2.5, 30, 122)))
  const color = (n: Note) => (colorBy === 'stem' ? STEM_COLOR[stem] : degreeColor(n.midi, doPitchClass(keyAt(n.start), sol)))

  const canvas = useCanvas((g, w, h) => {
    const rows = Math.ceil(h / row) + 1
    const key = keyAt(view.t0)
    for (let i = 0; i <= rows; i++) {
      const m = Math.floor(top) - i
      const y = Y(m)
      g.fillStyle = BLACK.has(((m % 12) + 12) % 12) ? '#17191b' : '#1b1e20'
      g.fillRect(0, y, w, row)
      // Rows of the key are lifted slightly; the tonic row carries a line.
      if (inKey(m, key)) { g.fillStyle = 'rgba(236,234,228,.028)'; g.fillRect(0, y, w, row) }
      g.fillStyle = m % 12 === key.tonic ? '#474c51' : '#23262a'
      g.fillRect(0, y + row - 1, w, 1)
    }
    drawGrid(g, w, h)
    g.textBaseline = 'middle'
    for (const n0 of notes) {
      let n = n0
      if (drag && drag.kind !== 'marquee' && drag.moved && selection.has(n.id)) n = applyDrag(n, drag)
      const x = X(n.start), x2 = X(n.end)
      if (x2 < -2 || x > w + 2) continue
      const y = Y(n.midi)
      if (y < -row || y > h) continue
      const bw = Math.max(3, x2 - x - 1), sel = selection.has(n.id)
      // Weaker evidence reads as a fainter block.
      g.globalAlpha = sel ? 1 : 0.42 + 0.58 * clamp(n.confidence / 0.8, 0, 1)
      g.fillStyle = color(n)
      g.beginPath(); g.roundRect(x, y + 1, bw, row - 2, 2.5); g.fill()
      g.globalAlpha = 1
      if (n.flags?.length && !n.edited) { g.strokeStyle = '#f7d27a'; g.setLineDash([3, 2]); g.lineWidth = 1; g.strokeRect(x + 0.5, y + 1.5, bw - 1, row - 3); g.setLineDash([]) }
      if (sel) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.roundRect(x, y + 1, bw, row - 2, 2.5); g.stroke() }
      if (n.contour && view.pps > 90 && n.articulations?.length) {
        g.strokeStyle = 'rgba(0,0,0,.65)'; g.lineWidth = 1.25; g.beginPath()
        n.contour.cents.forEach((c, i) => { const px = x + i * n.contour!.dt * view.pps, py = y + row / 2 - (clamp(c, -200, 200) / 100) * row; if (i) g.lineTo(px, py); else g.moveTo(px, py) })
        g.stroke()
      }
      const nm = n === n0 ? names.get(n.id)! : { name: noteName(n.midi, keyAt(n.start)), sol: solfege(n.midi, keyAt(n.start), sol) }
      if (row >= 11 && bw > 14) {
        const both = `${nm.sol} ${nm.name}`
        g.font = `600 ${Math.min(12, row - 3)}px ${FONT}`
        const label = noteLabel === 'both' && g.measureText(both).width < bw - 6 ? both : noteLabel === 'name' ? nm.name : nm.sol
        if (g.measureText(label).width < bw - 4) { g.fillStyle = '#121314'; g.fillText(label, x + 4, y + row / 2 + 0.5) }
      }
    }
    if (drag?.kind === 'marquee') {
      g.fillStyle = 'rgba(236,234,228,.08)'; g.strokeStyle = 'rgba(236,234,228,.5)'; g.lineWidth = 1
      const r = [Math.min(drag.x, drag.x2), Math.min(drag.y, drag.y2), Math.abs(drag.x2 - drag.x), Math.abs(drag.y2 - drag.y)] as const
      g.fillRect(...r); g.strokeRect(...r)
    }
  })

  const at = (e: React.PointerEvent | React.MouseEvent) => { const r = box.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const hit = (x: number, y: number): { note: Note; edge: 'start' | 'end' | 'move' } | null => {
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i], a = X(n.start), b = Math.max(a + 5, X(n.end)), ny = Y(n.midi)
      if (y >= ny && y < ny + row && x >= a - 2 && x <= b + 2) { const e = Math.min(7, (b - a) / 3); return { note: n, edge: x > b - e ? 'end' : x < a + e ? 'start' : 'move' } }
    }
    return null
  }
  const applyDrag = (n: Note, d: Exclude<Drag, { kind: 'marquee' }>): Note => {
    if (d.kind === 'move') { const s = Math.max(0, n.start + d.dt); return { ...n, midi: clamp(n.midi + d.dm, 12, 120), start: s, end: s + (n.end - n.start) } }
    if (d.kind === 'end') return { ...n, end: Math.max(n.start + 0.03, n.end + d.dt) }
    return { ...n, start: clamp(n.start + d.dt, 0, n.end - 0.03) }
  }
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const { x, y } = at(e)
    const st = useStudio.getState()
    const h = hit(x, y)
    box.current!.setPointerCapture(e.pointerId)
    if (!h) { setDrag({ kind: 'marquee', x, y, x2: x, y2: y, add: e.shiftKey }); return }
    if (e.shiftKey) st.select([h.note.id], 'toggle')
    else if (!selection.has(h.note.id)) st.select([h.note.id])
    void audition([h.note], presets[stem], { maxDuration: 2 }).catch(() => {})
    setDrag({ kind: h.edge, x, y, dt: 0, dm: 0, moved: false, note: h.note })
  }
  const move = (e: React.PointerEvent) => {
    const { x, y } = at(e)
    if (!drag) { const h = hit(x, y); setCursor(h ? (h.edge === 'move' ? 'grab' : 'ew-resize') : 'default'); return }
    if (drag.kind === 'marquee') { setDrag({ ...drag, x2: x, y2: y }); return }
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 4) return
    let dt = (x - drag.x) / view.pps
    if (useStudio.getState().snap && !e.altKey) { const ref = drag.kind === 'end' ? drag.note.end : drag.note.start; dt = snapTime(ref + dt, project.analysis) - ref }
    const dm = drag.kind === 'move' ? Math.round((drag.y - y) / row) : 0
    if (dm !== drag.dm) void audition([{ ...drag.note, midi: drag.note.midi + dm }], presets[stem], { maxDuration: 0.4 }).catch(() => {})
    setDrag({ ...drag, dt: drag.kind === 'move' && Math.abs(x - drag.x) < 5 ? 0 : dt, dm, moved: true })
  }
  const up = () => {
    if (!drag) return
    const st = useStudio.getState()
    if (drag.kind === 'marquee') {
      const [a, b] = [Math.min(drag.x, drag.x2), Math.max(drag.x, drag.x2)], [c, d] = [Math.min(drag.y, drag.y2), Math.max(drag.y, drag.y2)]
      if (b - a > 4 || d - c > 4) st.select(notes.filter((n) => X(n.end) > a && X(n.start) < b && Y(n.midi) + row > c && Y(n.midi) < d).map((n) => n.id), drag.add ? 'add' : 'set')
      else { st.select([]); player.seek(view.t0 + drag.x / view.pps) }
    } else if (drag.moved) {
      const d = drag
      st.editNotes(st.selection, (n) => {
        const r = applyDrag(n, d)
        // A changed pitch invalidates measurements made on the old one.
        return r.midi !== n.midi ? { ...r, freq: 440 * 2 ** ((r.midi - 69) / 12), cents: 0, contour: undefined, articulations: undefined } : r
      })
    }
    setDrag(null)
  }
  const add = (e: React.MouseEvent) => {
    const { x, y } = at(e)
    if (hit(x, y)) return
    const st = useStudio.getState()
    let t = view.t0 + x / view.pps
    if (st.snap) t = snapTime(t, project.analysis)
    const beat = 60 / (project.analysis!.rhythm.bpm || 120)
    const midi = Math.floor(top - y / row) + 1
    const id = st.addNote({ stem, midi, start: Math.max(0, t), end: Math.max(0, t) + beat / 2 })
    st.select([id])
    void audition([{ midi, start: 0, end: 0.4, velocity: 90 }], presets[stem]).catch(() => {})
  }
  return (
    <div className="flex min-h-0 flex-1">
      <Ladder stem={stem} top={top} row={row} notes={notes} onZoom={(d) => setRow((r) => clamp(r + d, 9, 34))} />
      <div ref={box} className="relative min-w-0 flex-1 touch-none overflow-hidden" style={{ cursor: drag && drag.kind === 'move' ? 'grabbing' : cursor }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)} onDoubleClick={add}>
        <canvas ref={canvas} className="absolute inset-0 size-full" aria-label={`Piano roll with ${notes.length} notes. Use the Note tab to step through and edit notes from the keyboard.`} role="img" />
        {!notes.length && <p className="pointer-events-none absolute inset-x-0 top-1/3 px-6 text-center text-dim">No notes were detected in this part. Double-click to add one.</p>}
      </div>
    </div>
  )
}

/** Sol-fa ladder: every pitch with its syllable, lit while it sounds in the transcription. */
function Ladder({ stem, top, row, notes, onZoom }: { stem: StemId; top: number; row: number; notes: Note[]; onZoom: (d: number) => void }) {
  const { solfege: sol, colorBy, presets } = useSettings()
  const keyAt = useKeyAt()
  const lit = useRef('')
  const [on, setOn] = useState<number[]>([])
  const t0 = useStudio((s) => s.view.t0)
  const [now, setNow] = useState(0)
  useFrame(() => {
    if (!player.playing) { if (lit.current) { lit.current = ''; setOn([]) } return }
    const t = player.position
    const a: number[] = []
    for (const n of notes) { if (n.start > t) break; if (n.end > t) a.push(n.midi) }
    const k = a.join()
    if (k !== lit.current) { lit.current = k; setOn(a); setNow(t) }
  })
  const key = keyAt(on.length ? now : t0)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = wrap.current!
    const f = (e: WheelEvent) => { e.preventDefault(); onZoom(e.deltaY > 0 ? -1 : 1) }
    el.addEventListener('wheel', f, { passive: false })
    return () => el.removeEventListener('wheel', f)
  }, [onZoom])
  const ref = useCanvas((g, w, h) => {
    const keyW = w * 0.42
    const compact = w < 120
    for (let i = 0; i <= Math.ceil(h / row) + 1; i++) {
      const m = Math.floor(top) - i, y = (top - m) * row, pc = ((m % 12) + 12) % 12
      const isOn = on.includes(m), diat = inKey(m, key)
      const col = colorBy === 'stem' ? STEM_COLOR[stem] : degreeColor(m, doPitchClass(key, sol))
      // Syllable column.
      if (isOn) { g.fillStyle = col; g.fillRect(0, y, w - (compact ? 0 : keyW), row - 1) }
      g.textBaseline = 'middle'
      if (row >= 10 && (diat || isOn)) {
        g.font = `${isOn || pc === key.tonic ? 700 : 500} ${Math.min(13, row - 2)}px ${FONT}`
        g.fillStyle = isOn ? '#121314' : pc === key.tonic ? C.text : C.dim
        g.textAlign = 'right'
        g.fillText(solfege(m, key, sol), w - (compact ? 6 : keyW + 10), y + row / 2 + 0.5)
        if (!compact) { g.textAlign = 'left'; g.font = `${Math.min(11, row - 3)}px ${FONT}`; g.fillStyle = isOn ? '#121314' : C.faint; g.fillText(noteName(m, key), 14, y + row / 2 + 0.5) }
      }
      if (compact) continue
      // Keyboard.
      const black = BLACK.has(pc)
      g.fillStyle = isOn ? col : black ? '#0f1011' : '#d8d5cd'
      g.fillRect(w - keyW, y, black ? keyW * 0.64 : keyW, row)
      if (black && !isOn) { g.fillStyle = '#d8d5cd'; g.fillRect(w - keyW * 0.36, y, keyW * 0.36, row) }
      if (black) { g.fillStyle = '#8d8a83'; g.fillRect(w - keyW * 0.36, y + row / 2, keyW * 0.36, 1) }
      if (pc === 0 || pc === 5) { g.fillStyle = '#8d8a83'; g.fillRect(w - keyW, y + row - 1, keyW, 1) }
      if (pc === 0 && row >= 11) { g.fillStyle = '#3a3c3e'; g.font = `600 ${Math.min(10, row - 3)}px ${FONT}`; g.textAlign = 'right'; g.fillText(`C${Math.floor(m / 12) - 1}`, w - 4, y + row / 2 + 0.5) }
    }
  })
  return (
    <div ref={wrap} className="w-(--gutter) shrink-0 cursor-pointer border-r border-line bg-panel" title="Click to hear a pitch. Scroll to zoom rows."
      onPointerDown={(e) => {
        const midi = Math.floor(top - (e.clientY - e.currentTarget.getBoundingClientRect().top) / row) + 1
        void audition([{ midi, start: 0, end: 0.8, velocity: 95 }], stem === 'drums' ? 'piano' : presets[stem]).catch(() => {})
      }}>
      <canvas ref={ref} className="size-full" aria-hidden />
    </div>
  )
}

/** Bar and beat lines from the detected grid, thinned out when zoomed away. */
export function drawGrid(g: CanvasRenderingContext2D, w: number, h: number) {
  const { view, project } = useStudio.getState()
  const r = project?.analysis?.rhythm
  if (!r || r.beats.length < 2) return
  const beatPx = (60 / (r.bpm || 120)) * view.pps
  const every = Math.max(1, 2 ** Math.ceil(Math.log2(22 / Math.max(1, beatPx * r.beatsPerBar))))
  for (let i = 0; i < r.beats.length; i++) {
    const b = r.beats[i], x = (b.time - view.t0) * view.pps
    if (x > w) break
    if (beatPx > 56 && i + 1 < r.beats.length && x > -beatPx) {
      g.fillStyle = 'rgba(236,234,228,.035)'
      for (let k = 1; k < 4; k++) g.fillRect(Math.round(x + (k * (r.beats[i + 1].time - b.time) * view.pps) / 4), 0, 1, h)
    }
    if (x < 0) continue
    if (b.beat === 1 ? (b.bar - 1) % every === 0 : beatPx > 12) { g.fillStyle = b.beat === 1 ? 'rgba(236,234,228,.2)' : 'rgba(236,234,228,.075)'; g.fillRect(Math.round(x), 0, 1, h) }
  }
}

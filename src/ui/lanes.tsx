import { useMemo, useRef } from 'react'
import type { DrumClass, StemId } from '../engine/types'
import { chordName, romanNumeral } from '../engine/theory/chords'
import { DRUM_LABEL, DRUM_ORDER } from '../engine/drums/drums'
import { clamp } from '../engine/dsp/util'
import { player } from '../audio/player'
import { auditionDrum } from '../audio/synth'
import { session, useStudio } from '../state/studio'
import { useCanvas, useFrame, useTimelineWheel } from './canvas'
import { useKeyAt, useLoop } from './hooks'
import { drawGrid } from './PianoRoll'
import { C, FONT, STEM_COLOR, time } from './theme'

/** Click to seek, drag to loop. Shared by the ruler and the waveforms. */
function useScrub(onDown?: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const start = useRef<number | null>(null)
  const at = (e: React.PointerEvent) => { const { view } = useStudio.getState(); return view.t0 + (e.clientX - ref.current!.getBoundingClientRect().left) / view.pps }
  return {
    ref,
    onPointerDown: (e: React.PointerEvent) => { if (e.button) return; onDown?.(); ref.current!.setPointerCapture(e.pointerId); start.current = at(e) },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current === null) return
      const t = at(e), { view } = useStudio.getState()
      if (Math.abs(t - start.current) * view.pps > 6) player.setLoop({ start: Math.max(0, Math.min(t, start.current)), end: Math.min(player.duration, Math.max(t, start.current)) })
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (start.current === null) return
      const t = at(e), { view } = useStudio.getState()
      if (Math.abs(t - start.current) * view.pps <= 6) player.seek(t); else player.seek(Math.max(0, Math.min(t, start.current)))
      start.current = null
    },
    onPointerCancel: () => { start.current = null },
  }
}
function drawLoop(g: CanvasRenderingContext2D, h: number, loop: { start: number; end: number } | null, view: { t0: number; pps: number }, strong = false) {
  if (!loop) return
  const a = (loop.start - view.t0) * view.pps, b = (loop.end - view.t0) * view.pps
  g.fillStyle = strong ? 'rgba(236,234,228,.3)' : 'rgba(236,234,228,.07)'
  g.fillRect(a, 0, b - a, h)
  g.fillStyle = C.text; g.fillRect(a, 0, 1, h); g.fillRect(b - 1, 0, 1, h)
}

export function Ruler() {
  const a = useStudio((s) => s.project?.analysis)
  const view = useStudio((s) => s.view)
  const loop = useLoop()
  const scrub = useScrub()
  useTimelineWheel(scrub.ref)
  const ref = useCanvas((g, w, h) => {
    drawLoop(g, h, loop, view, true)
    g.font = `11px ${FONT}`; g.textBaseline = 'middle'
    const r = a?.rhythm
    if (r && r.beats.length > 1) {
      const barPx = (60 / r.bpm) * r.beatsPerBar * view.pps, every = Math.max(1, 2 ** Math.ceil(Math.log2(44 / barPx)))
      for (const b of r.beats) {
        const x = (b.time - view.t0) * view.pps
        if (x < -40 || x > w) continue
        if (b.beat !== 1) { if (barPx > 90) { g.fillStyle = '#4a4f55'; g.fillRect(Math.round(x), h - 5, 1, 5) } continue }
        if ((b.bar - 1) % every) continue
        g.fillStyle = '#6a7076'; g.fillRect(Math.round(x), h - 11, 1, 11)
        g.fillStyle = C.dim; g.fillText(String(b.bar), x + 4, h / 2)
      }
    } else {
      const step = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * view.pps > 60) ?? 300
      for (let t = Math.floor(view.t0 / step) * step; (t - view.t0) * view.pps < w; t += step) { const x = (t - view.t0) * view.pps; g.fillStyle = '#6a7076'; g.fillRect(x, h - 8, 1, 8); g.fillStyle = C.dim; g.fillText(time(t), x + 4, h / 2) }
    }
  })
  return <div {...scrub} className="relative h-6 touch-none cursor-text bg-panel" title="Click to move the playhead. Drag to set a loop."><canvas ref={ref} className="absolute inset-0 size-full" aria-hidden /></div>
}

export function StructureLane() {
  const a = useStudio((s) => s.project!.analysis!)
  const view = useStudio((s) => s.view)
  const keyAt = useKeyAt()
  const scrub = useRef<HTMLDivElement>(null)
  useTimelineWheel(scrub)
  const ref = useCanvas((g, w) => {
    g.textBaseline = 'middle'
    const x = (t: number) => (t - view.t0) * view.pps
    const fit = (s: string, max: number) => { while (s && g.measureText(s).width > max) s = s.slice(0, -1); return s }
    for (const s of a.sections) {
      const p = x(s.start), q = x(s.end)
      if (q < 0 || p > w) continue
      g.fillStyle = s.group % 2 ? '#24282b' : '#2b2f33'; g.fillRect(p, 0, q - p - 1, 19)
      g.font = `600 11px ${FONT}`; g.fillStyle = C.dim
      g.fillText(fit(s.label, q - Math.max(p, 0) - 10), Math.max(p, 0) + 6, 10)
    }
    for (const c of a.chords) {
      const p = x(c.start), q = x(c.end)
      if (q < 0 || p > w) continue
      g.fillStyle = c.root < 0 ? '#191b1d' : '#1f2225'; g.fillRect(p, 21, q - p - 1, 34)
      if (c.root < 0) continue
      const k = keyAt(c.start), left = Math.max(p, 0) + 5, room = q - left - 3
      g.globalAlpha = 0.55 + 0.45 * clamp(c.confidence * 1.4, 0, 1)
      g.font = `600 12px ${FONT}`; g.fillStyle = C.text
      const nm = chordName(c, k)
      if (g.measureText(nm).width < room) { g.fillText(nm, left, 32); g.font = `10.5px ${FONT}`; g.fillStyle = C.faint; g.fillText(fit(romanNumeral(c, k), room), left, 46) }
      g.globalAlpha = 1
    }
  })
  return (
    <div ref={scrub} className="relative h-[56px] cursor-pointer" title="Click a chord or section to loop it"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect(), t = view.t0 + (e.clientX - r.left) / view.pps
        const list = e.clientY - r.top < 20 ? a.sections : a.chords
        const hit = list.find((s) => t >= s.start && t < s.end)
        if (hit) { player.setLoop({ start: hit.start, end: hit.end }); player.seek(hit.start) }
      }}>
      <canvas ref={ref} className="absolute inset-0 size-full" role="img" aria-label="Sections and chords over time. The Theory tab lists the same information as text." />
    </div>
  )
}

/** Peak envelope at 200 points per second, computed once per track. */
function envelope(id: string): Float32Array | null {
  const hit = session.overviews.get(id)
  if (hit) return hit
  const a = session.audio.get(id)
  if (!a) return null
  const step = 220, out = new Float32Array(Math.ceil(a.l.length / step))
  for (let i = 0; i < out.length; i++) { let m = 0; for (let j = i * step, e = Math.min(a.l.length, j + step); j < e; j += 2) { const v = a.l[j] < 0 ? -a.l[j] : a.l[j]; if (v > m) m = v } out[i] = (m * a.gain) / 32767 }
  session.overviews.set(id, out)
  return out
}

export function WaveLane({ stem }: { stem: StemId }) {
  const view = useStudio((s) => s.view)
  const focus = useStudio((s) => s.focus)
  const ready = useStudio((s) => s.stemsReady)
  const ch = useStudio((s) => s.channels[stem])
  const source = useStudio((s) => (s.project!.quick && !s.stemsReady ? 'whole' : s.project!.source))
  const a = useStudio((s) => s.project!.analysis)
  const loop = useLoop()
  const scrub = useScrub(() => useStudio.getState().setFocus(stem))
  useTimelineWheel(scrub.ref)
  // Read as a whole, there is no waveform per part, so the lanes show what was detected.
  const env = useMemo(() => (source === 'whole' && a ? null : ready || source !== 'mix' ? envelope(source === 'mix' ? stem : 'mix') : null), [ready, stem, source, a])
  const scale = useMemo(() => { let m = 0; if (env) for (const v of env) m = Math.max(m, v); return m > 0.02 ? 1 / Math.max(m, 0.12) : 0 }, [env])
  const ref = useCanvas((g, w, h) => {
    if (focus === stem) { g.fillStyle = '#1e2124'; g.fillRect(0, 0, w, h) }
    drawGrid(g, w, h)
    drawLoop(g, h, loop, view)
    const mid = h / 2
    g.globalAlpha = ch.mute ? 0.25 : ch.synth ? 0.3 : focus === stem ? 0.95 : 0.7
    g.fillStyle = STEM_COLOR[stem]
    if (env) {
      const rate = 44100 / 220
      for (let x = 0; x < w; x++) {
        const i0 = Math.floor((view.t0 + x / view.pps) * rate), i1 = Math.max(i0 + 1, Math.floor((view.t0 + (x + 1) / view.pps) * rate))
        if (i0 >= env.length) break
        let m = 0
        for (let i = i0; i < i1; i++) if (env[i] > m) m = env[i]
        const y = Math.max(0.5, m * scale * (mid - 3))
        g.fillRect(x, mid - y, 1, y * 2)
      }
    }
    g.globalAlpha = 1
    if (!env && a) {
      // Analysis without audio: show the notes themselves.
      g.fillStyle = STEM_COLOR[stem]
      const ns = stem === 'drums' ? a.drums.map((d) => ({ start: d.time, end: d.time + 0.05, midi: d.gm })) : a.notes.filter((n) => n.stem === stem)
      let lo = 127, hi = 0
      for (const n of ns) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi) }
      for (const n of ns) g.fillRect((n.start - view.t0) * view.pps, 5 + (1 - (n.midi - lo) / Math.max(1, hi - lo)) * (h - 13), Math.max(1.5, (n.end - n.start) * view.pps - 1), 3)
    }
  })
  return <div {...scrub} className="relative h-full touch-none"><canvas ref={ref} className="absolute inset-0 size-full" aria-hidden /></div>
}

export function DrumLane() {
  const a = useStudio((s) => s.project!.analysis!)
  const view = useStudio((s) => s.view)
  const loop = useLoop()
  const rows = useMemo(() => DRUM_ORDER.filter((c) => c !== 'other' || a.drums.some((d) => d.cls === 'other')), [a.drums])
  const scrub = useScrub()
  useTimelineWheel(scrub.ref)
  const lit = useRef<Partial<Record<DrumClass, HTMLElement | null>>>({})
  useFrame(() => {
    const t = player.position
    for (const c of rows) { const el = lit.current[c]; if (el) el.style.opacity = player.playing && a.drums.some((d) => d.cls === c && t >= d.time && t < d.time + 0.09) ? '1' : '0' }
  })
  const ref = useCanvas((g, w, h) => {
    const rh = h / rows.length
    rows.forEach((_, i) => { g.fillStyle = i % 2 ? '#191b1d' : '#1b1e20'; g.fillRect(0, i * rh, w, rh) })
    for (const f of a.drumAnalysis.fills) {
      const x = (f.start - view.t0) * view.pps, x2 = (f.end - view.t0) * view.pps
      if (x2 < 0 || x > w) continue
      g.fillStyle = 'rgba(232,176,74,.12)'; g.fillRect(x, 0, x2 - x, h)
      g.fillStyle = '#e8b04a'; g.font = `600 11px ${FONT}`; g.textBaseline = 'top'; if (x2 - x > 26) g.fillText('Fill', x + 5, 4)
    }
    drawGrid(g, w, h); drawLoop(g, h, loop, view)
    g.fillStyle = STEM_COLOR.drums
    for (const d of a.drums) {
      const x = (d.time - view.t0) * view.pps
      if (x < -8 || x > w + 8) continue
      const i = rows.indexOf(d.cls)
      if (i < 0) continue
      const s = Math.min(rh * 0.36, 9) * (0.55 + 0.45 * (d.velocity / 127)), y = (i + 0.5) * rh
      g.globalAlpha = 0.45 + 0.55 * d.confidence
      g.beginPath()
      if (d.cls === 'hihat' || d.cls === 'cymbal') { g.lineWidth = 1.8; g.strokeStyle = STEM_COLOR.drums; const q = Math.min(s, view.pps * 0.06 + 2) * 0.8; g.moveTo(x - q, y - q); g.lineTo(x + q, y + q); g.moveTo(x + q, y - q); g.lineTo(x - q, y + q); g.stroke() } else { g.arc(x, y, Math.min(s, view.pps * 0.08 + 2), 0, 7); g.fill() }
      if (d.gm === 46) { g.beginPath(); g.lineWidth = 1; g.arc(x, y, s, 0, 7); g.stroke() }
    }
    g.globalAlpha = 1
  })
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-(--gutter) shrink-0 flex-col border-r border-line bg-panel">
        {rows.map((c) => (
          <button key={c} type="button" onClick={() => void auditionDrum(c).catch(() => {})} className="relative flex min-h-0 flex-1 items-center justify-between overflow-hidden px-3 text-left hover:bg-raised">
            <span ref={(el) => { lit.current[c] = el }} className="absolute inset-0 opacity-0" style={{ background: `${STEM_COLOR.drums}55` }} />
            <span className="relative truncate font-medium">{DRUM_LABEL[c]}</span><span className="num relative text-faint max-sm:hidden">{a.drums.filter((d) => d.cls === c).length}</span>
          </button>
        ))}
      </div>
      <div {...scrub} className="relative min-w-0 flex-1 touch-none">
        <canvas ref={ref} className="absolute inset-0 size-full" role="img" aria-label={`Drum timeline with ${a.drums.length} hits`} />
        {!a.drums.length && <p className="pointer-events-none absolute inset-x-0 top-1/3 text-center text-dim">No drum hits were detected.</p>}
      </div>
    </div>
  )
}

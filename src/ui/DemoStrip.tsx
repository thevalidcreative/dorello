import { useEffect, useMemo, useRef, useState } from 'react'
import type { Note } from '../engine/types'
import { doPitchClass, keyName, noteName, solfege } from '../engine/theory/solfege'
import { chordName } from '../engine/theory/chords'
import { audition } from '../audio/synth'
import { useSettings } from '../state/settings'
import type { Analysis } from '../engine/types'
import { useCanvas } from './canvas'
import { C, FONT, degreeColor } from './theme'

type Strip = Pick<Analysis, 'key' | 'rhythm' | 'chords' | 'notes'>
/** Eight bars of the bundled demo, exactly as the app analysed it (public/demo/analysis.json). */
export function DemoStrip() {
  const [a, set] = useState<Strip | null>(null)
  const sol = useSettings((s) => s.solfege)
  const [hot, setHot] = useState<string | null>(null)
  useEffect(() => { void fetch(`${import.meta.env.BASE_URL}demo/analysis.json`).then((r) => (r.ok ? r.json() : null)).then(set).catch(() => {}) }, [])
  const bass = useMemo(() => a?.notes.filter((n) => n.stem === 'bass') ?? [], [a])
  const box = useRef<HTMLDivElement>(null)
  const lo = Math.min(...bass.map((n) => n.midi)), hi = Math.max(...bass.map((n) => n.midi))
  const span = (w: number) => { const t0 = a!.rhythm.downbeats[0], bars = w < 600 ? 4 : 8; return { t0, len: (a!.rhythm.downbeats[bars] ?? a!.rhythm.beats.at(-1)!.time) - t0, bars } }
  const TOP = 30
  const place = (n: Note, w: number, h: number) => { const { t0, len } = span(w), rh = (h - TOP - 12) / (hi - lo + 1); return { x: ((n.start - t0) / len) * w, w: ((n.end - n.start) / len) * w - 2, y: TOP + (hi - n.midi) * rh + rh / 2 - 9, h: 18 } }
  const ref = useCanvas((g, w, h) => {
    if (!a || !bass.length) return
    const { t0, len, bars } = span(w)
    g.textBaseline = 'middle'
    for (let i = 0; i < bars; i++) { const x = ((a.rhythm.downbeats[i] - t0) / len) * w; if (i) { g.fillStyle = C.line; g.fillRect(Math.round(x), 0, 1, h) } }
    g.font = `600 12px ${FONT}`
    let last = -99
    for (const c of a.chords) { const x = ((c.start - t0) / len) * w; if (c.root < 0 || x > w - 20 || x < -2 || x - last < 34) continue; g.fillStyle = C.dim; g.fillText(chordName(c, a.key.best), x + 6, 12); last = x }
    for (const n of bass) {
      const b = place(n, w, h)
      if (b.x > w || b.x + b.w < 0) continue
      g.fillStyle = degreeColor(n.midi, doPitchClass(a.key.best, sol)); g.globalAlpha = hot && hot !== n.id ? 0.55 : 1
      g.beginPath(); g.roundRect(b.x, b.y, Math.max(2, b.w), Math.max(4, b.h - 1), 2); g.fill()
      const s = solfege(n.midi, a.key.best, sol); g.font = `700 ${12}px ${FONT}`
      if (b.h >= 11 && g.measureText(s).width + 5 < b.w) { g.fillStyle = '#121314'; g.fillText(s, b.x + 4, b.y + b.h / 2) }
      g.globalAlpha = 1
    }
  })
  if (!a || !bass.length) return null
  const at = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return bass.find((n) => { const b = place(n, r.width, r.height); return x >= b.x && x <= b.x + b.w && y >= b.y - 2 && y <= b.y + b.h + 2 }) }
  return (
    <figure>
      <div ref={box} className="h-60 cursor-pointer overflow-hidden rounded-[8px] bg-panel" onPointerMove={(e) => setHot(at(e)?.id ?? null)} onPointerLeave={() => setHot(null)}
        onPointerDown={(e) => { const n = at(e); if (n) void audition([{ ...n, start: 0, end: n.end - n.start }], 'bass').catch(() => {}) }}>
        <canvas ref={ref} className="size-full" role="img" aria-label={`Bass line of the demo song: ${bass.slice(0, 16).map((n) => `${solfege(n.midi, a.key.best, sol)} ${noteName(n.midi, a.key.best)}`).join(', ')}`} />
      </div>
      <figcaption className="mt-2 text-dim">The bass line of the demo song as the app heard it, in {keyName(a.key.best)}. Click a note to play it.</figcaption>
    </figure>
  )
}

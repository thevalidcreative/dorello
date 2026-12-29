import { useEffect, useRef } from 'react'
import { player } from '../audio/player'
import { useStudio } from '../state/studio'

/** A canvas that redraws when its inputs or its size change, at device resolution. */
export function useCanvas(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
  const ref = useRef<HTMLCanvasElement>(null)
  const fn = useRef(draw)
  const raf = useRef(0)
  const kick = useRef(() => {})
  useEffect(() => {
    kick.current = () => {
      cancelAnimationFrame(raf.current)
      raf.current = requestAnimationFrame(() => {
        const c = ref.current
        if (!c) return
        const w = c.clientWidth, h = c.clientHeight, d = Math.min(3, devicePixelRatio || 1)
        if (!w || !h) return
        if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d) }
        const g = c.getContext('2d')!
        g.setTransform(d, 0, 0, d, 0, 0)
        g.clearRect(0, 0, w, h)
        fn.current(g, w, h)
      })
    }
    const ro = new ResizeObserver(() => kick.current())
    if (ref.current) ro.observe(ref.current)
    void document.fonts?.ready.then(() => kick.current())
    return () => { ro.disconnect(); cancelAnimationFrame(raf.current) }
  }, [])
  useEffect(() => { fn.current = draw; kick.current() })
  return ref
}

/** Runs on every animation frame while mounted. */
export function useFrame(f: () => void) {
  const fn = useRef(f)
  useEffect(() => { fn.current = f })
  useEffect(() => {
    let id = 0
    const loop = () => { fn.current(); id = requestAnimationFrame(loop) }
    id = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(id)
  }, [])
}

/** Horizontal wheel pans, Ctrl/⌘ or pinch zooms around the pointer. Plain vertical wheel goes to `vertical`. */
export function useTimelineWheel(ref: React.RefObject<HTMLElement | null>, vertical?: (dy: number) => void) {
  const v = useRef(vertical)
  useEffect(() => { v.current = vertical })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const on = (e: WheelEvent) => {
      const { view, setView } = useStudio.getState()
      const x = e.clientX - el.getBoundingClientRect().left
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const t = view.t0 + x / view.pps
        const pps = Math.max(2, Math.min(900, view.pps * Math.exp(-e.deltaY * 0.004)))
        setView({ pps, t0: t - x / pps })
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault()
        setView({ t0: view.t0 + (e.deltaX || e.deltaY) / view.pps })
      } else if (v.current) { e.preventDefault(); v.current(e.deltaY) }
    }
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [ref])
}
export const seekOrLoop = (a: number, b: number) => {
  if (Math.abs(b - a) < 0.08) player.seek(a)
  else { player.setLoop({ start: Math.min(a, b), end: Math.max(a, b) }); player.seek(Math.min(a, b)) }
}

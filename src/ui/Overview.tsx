import { useEffect, useRef } from 'react'
import WaveSurfer from 'wavesurfer.js'
import { player } from '../audio/player'
import { useStudio } from '../state/studio'
import { useFrame } from './canvas'
import { useLoop } from './hooks'

/** Whole-song waveform. Click to seek; the framed area is what the timeline below shows. */
export function Overview({ peaks, duration, width }: { peaks: number[]; duration: number; width: () => number }) {
  const host = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null)
  const loop = useLoop()
  useEffect(() => {
    if (!peaks.length) return
    const ws = WaveSurfer.create({ container: host.current!, height: 40, waveColor: '#6d7379', progressColor: '#6d7379', cursorWidth: 0, interact: false, normalize: true, peaks: [peaks], duration, barWidth: 0 })
    return () => ws.destroy()
  }, [peaks, duration])
  useFrame(() => {
    const w = box.current?.clientWidth ?? 0
    if (!w || !frame.current || !head.current) return
    const { t0, pps } = useStudio.getState().view
    const span = Math.min(duration - t0, width() / pps)
    frame.current.style.transform = `translateX(${(t0 / duration) * w}px)`
    frame.current.style.width = `${Math.max(3, (span / duration) * w)}px`
    head.current.style.transform = `translateX(${(player.position / duration) * w}px)`
  })
  const seek = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect(), t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration
    player.seek(t)
    const { view, setView } = useStudio.getState()
    const span = width() / view.pps
    if (t < view.t0 || t > view.t0 + span) setView({ t0: t - span * 0.2 })
  }
  return (
    <div ref={box} className="relative h-10 cursor-pointer touch-none overflow-hidden bg-bg" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e) }} onPointerMove={(e) => { if (e.buttons & 1) seek(e) }}>
      <div ref={host} className="pointer-events-none" aria-hidden />
      {loop && <div className="pointer-events-none absolute inset-y-0 bg-text/20" style={{ left: `${(loop.start / duration) * 100}%`, width: `${((loop.end - loop.start) / duration) * 100}%` }} />}
      <div ref={frame} className="pointer-events-none absolute inset-y-0 left-0 rounded-[2px] border border-text/60 bg-text/5" />
      <div ref={head} className="pointer-events-none absolute inset-y-0 left-0 w-px bg-white" />
    </div>
  )
}

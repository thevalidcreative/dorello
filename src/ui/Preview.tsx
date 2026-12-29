import { useRef } from 'react'
import { player } from '../audio/player'
import { useCanvas, useFrame } from './canvas'
import { C } from './theme'

/** Small seekable waveform for the import screen. */
export function Overview({ peaks, duration }: { peaks: number[]; duration: number }) {
  const head = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null)
  const ref = useCanvas((g, w, h) => {
    const max = Math.max(...peaks, 0.05)
    g.fillStyle = C.dim
    for (let x = 0; x < w; x++) { const y = Math.max(0.5, (peaks[Math.floor((x / w) * peaks.length)] / max) * (h / 2 - 1)); g.fillRect(x, h / 2 - y, 1, y * 2) }
  })
  useFrame(() => { if (head.current && box.current) head.current.style.transform = `translateX(${(player.position / duration) * box.current.clientWidth}px)` })
  const seek = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); player.seek(((e.clientX - r.left) / r.width) * duration) }
  return <div ref={box} className="relative h-14 cursor-pointer touch-none" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e) }} onPointerMove={(e) => { if (e.buttons & 1) seek(e) }}><canvas ref={ref} className="size-full" role="img" aria-label="Waveform" /><div ref={head} className="pointer-events-none absolute inset-y-0 left-0 w-px bg-white" /></div>
}

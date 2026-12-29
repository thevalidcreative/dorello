import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { player } from '../audio/player'
import { keyAtFn, useStudio } from '../state/studio'
import { useSettings } from '../state/settings'
import type { Analysis, Chord } from '../engine/types'
import { bisect } from '../engine/dsp/util'

export const usePlaying = () => useSyncExternalStore((f) => player.subscribe(f), () => player.playing)
export const useRate = () => useSyncExternalStore((f) => player.subscribe(f), () => player.rate)
export const useLoop = () => useSyncExternalStore((f) => player.subscribe(f), () => player.loop)
/** Low-rate position for text readouts; canvases read the transport directly. */
export function usePosition(hz = 12): number {
  const [p, set] = useState(player.position)
  useEffect(() => {
    const id = setInterval(() => set(player.position), 1000 / hz)
    return () => clearInterval(id)
  }, [hz])
  return p
}
export function useKeyAt() {
  const project = useStudio((s) => s.project)
  const follow = useSettings((s) => s.followModulation)
  return useMemo(() => keyAtFn(project, follow), [project, follow])
}
export function chordAt(chords: Chord[], t: number): Chord | null {
  const i = bisect(chords.map((c) => c.start), t)
  return i >= 0 && t < chords[i].end ? chords[i] : null
}
/** Nearest 16th on the detected beat grid. */
export function snapTime(t: number, a: Analysis | null | undefined): number {
  const beats = a?.rhythm.beats
  if (!beats || beats.length < 2) return t
  const i = Math.max(0, Math.min(beats.length - 2, bisect(beats.map((b) => b.time), t)))
  const len = beats[i + 1].time - beats[i].time
  return beats[i].time + (Math.round(((t - beats[i].time) / len) * 4) * len) / 4
}

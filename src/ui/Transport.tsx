import { Pause, Play, Repeat, SkipBack, Timer, ZoomIn, ZoomOut } from 'lucide-react'
import { bisect } from '../engine/dsp/util'
import { chordName } from '../engine/theory/chords'
import { player } from '../audio/player'
import { useStudio } from '../state/studio'
import { IconButton, Segmented } from './controls'
import { chordAt, useKeyAt, useLoop, usePlaying, usePosition, useRate } from './hooks'
import { time } from './theme'

export const RATES = [0.5, 0.75, 1, 1.25, 1.5]
export function Transport({ width }: { width: () => number }) {
  const playing = usePlaying(), rate = useRate(), loop = useLoop(), t = usePosition()
  const a = useStudio((s) => s.project?.analysis)
  const duration = useStudio((s) => s.project?.meta.duration ?? 0)
  const { original, stemsReady, metronome, setOriginal, setMetronome, setView } = useStudio()
  const mix = useStudio((s) => s.project?.source === 'mix')
  const keyAt = useKeyAt()
  const beats = a?.rhythm.beats ?? []
  const b = beats.length ? beats[Math.max(0, bisect(beats.map((x) => x.time), t + 0.01))] : null
  const chord = a ? chordAt(a.chords, t) : null
  const zoom = (k: number) => { const { view } = useStudio.getState(), w = width(), c = view.t0 + w / 2 / view.pps, pps = Math.max(2, Math.min(900, view.pps * k)); setView({ pps, t0: c - w / 2 / pps }) }
  return (
    <div className="flex h-14 shrink-0 items-center gap-x-4 overflow-x-auto border-t border-line bg-panel px-3" role="toolbar" aria-label="Playback">
      <div className="flex items-center gap-1">
        <IconButton label="Back to start" onClick={() => player.seek(player.loop?.start ?? 0)}><SkipBack size={16} /></IconButton>
        <button type="button" aria-label={playing ? 'Pause' : 'Play'} title="Space" onClick={() => player.toggle()} className="flex size-10 items-center justify-center rounded-full bg-text text-bg hover:bg-white">{playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}</button>
        <IconButton label={loop ? 'Clear loop' : 'Loop the bar at the playhead'} active={!!loop} onClick={() => {
          if (loop) return player.setLoop(null)
          const d = a?.rhythm.downbeats ?? [], i = Math.max(0, bisect(d, player.position))
          player.setLoop(d.length > 1 ? { start: d[i] ?? 0, end: d[i + 1] ?? duration } : { start: player.position, end: Math.min(duration, player.position + 4) })
        }}><Repeat size={16} /></IconButton>
      </div>
      <div className="num flex items-baseline gap-2 whitespace-nowrap"><span className="min-w-[4.6rem] text-[17px] font-semibold">{time(t, true)}</span><span className="text-faint">{time(duration)}</span></div>
      {b && <div className="num whitespace-nowrap"><span className="text-faint">Bar </span><span className="inline-block min-w-9 font-semibold">{b.bar}.{b.beat}</span></div>}
      {a && <div className="min-w-24 whitespace-nowrap max-lg:hidden"><span className="text-faint">Chord </span><span className="font-semibold">{chord && chord.root >= 0 ? chordName(chord, keyAt(t)) : '–'}</span></div>}
      <span className="flex-1" />
      {mix && stemsReady && <Segmented label="Listen to" value={original ? 'o' : 's'} onChange={(v) => setOriginal(v === 'o')} options={[{ value: 'o', label: 'Original' }, { value: 's', label: 'Stems' }]} />}
      <Segmented label="Speed" value={rate} onChange={(r) => player.setRate(r)} options={RATES.map((r) => ({ value: r, label: `${r}×` }))} className="num" />
      <div className="flex items-center gap-0.5">
        <IconButton label="Metronome on detected beats" active={metronome} disabled={beats.length < 2} onClick={() => setMetronome(!metronome)}><Timer size={16} /></IconButton>
        <IconButton label="Zoom out" onClick={() => zoom(1 / 1.5)}><ZoomOut size={16} /></IconButton>
        <IconButton label="Zoom in" onClick={() => zoom(1.5)}><ZoomIn size={16} /></IconButton>
      </div>
    </div>
  )
}

import clsx from 'clsx'
import { AudioLines, Music2 } from 'lucide-react'
import { useMemo, useRef } from 'react'
import type { StemId } from '../engine/types'
import { player } from '../audio/player'
import { useStudio } from '../state/studio'
import { useJob } from '../state/job'
import { useFrame } from './canvas'
import { STEM_COLOR, STEM_NAME, pct } from './theme'

export function StemHeader({ stem }: { stem: StemId }) {
  const ch = useStudio((s) => s.channels[stem])
  const focus = useStudio((s) => s.focus === stem)
  const project = useStudio((s) => s.project)!
  const audio = useStudio((s) => s.audioReady)
  const quick = useStudio((s) => !!s.project!.quick && !s.stemsReady)
  const { channel, setFocus } = useStudio.getState()
  const stage = useJob((s) => (s.running ? s.stages.find((x) => x.id === stem) : undefined))
  const separating = useJob((s) => s.running && s.stages.some((x) => x.id === 'separate' && x.fraction < 1))
  const a = project.analysis
  const info = a?.stems.find((s) => s.id === stem)
  const stats = useMemo(() => {
    if (!a) return null
    if (stem === 'drums') return { n: a.drums.length, c: a.drums.reduce((s, d) => s + d.confidence, 0) / (a.drums.length || 1) }
    const ns = a.notes.filter((n) => n.stem === stem)
    return { n: ns.length, c: ns.reduce((s, n) => s + n.confidence, 0) / (ns.length || 1) }
  }, [a, stem])
  const meter = useRef<HTMLDivElement>(null)
  useFrame(() => { if (meter.current) { const p = player.playing ? player.peaks[project.source === 'mix' && !quick ? stem : 'mix'] ?? 0 : 0; meter.current.style.transform = `scaleX(${Math.min(1, Math.sqrt(p))})` } })
  const name = project.stemNames[stem] ?? STEM_NAME[stem]
  const status = stage ? (stage.fraction >= 1 ? 'Transcribed' : stage.fraction > 0 ? `Transcribing ${pct(stage.fraction)}` : separating ? 'Separating' : 'Waiting')
    : info?.silent ? 'Not heard in this song' : stats && a ? (stats.n ? `${stats.n} ${stem === 'drums' ? 'hits' : 'notes'}, ${pct(stats.c)} confidence` : 'Nothing detected') : 'Not analysed'
  const btn = 'tight inline-flex h-6 min-w-6 items-center justify-center rounded-[4px] border px-1 text-[11px] font-semibold transition-colors'
  return (
    <div className={clsx('relative flex h-full items-stretch overflow-hidden border-r border-line', focus ? 'bg-raised' : 'bg-panel', info?.silent && 'opacity-60')}>
      <span className="w-[3px] shrink-0" style={{ background: STEM_COLOR[stem] }} />
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-1 pr-2 pl-2.5">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => setFocus(stem)} aria-pressed={focus} className="min-w-0 flex-1 truncate text-left font-semibold max-sm:text-[12px] max-sm:[font-stretch:84%]" title={`${name}: ${status}`}>{name}{!!stats?.n && !stage && <span className="num ml-1.5 hidden font-normal text-faint sm:[@media(max-height:800px)]:inline">{stats.n}</span>}</button>
          <button type="button" className={clsx(btn, 'disabled:opacity-35', ch.mute ? 'border-transparent bg-bad text-bg' : 'border-line text-dim hover:text-text')} aria-pressed={ch.mute} disabled={quick && !ch.synth} aria-label={`Mute ${name}`} title="Mute" onClick={() => channel(stem, { mute: !ch.mute })}>M</button>
          {!quick && <button type="button" className={clsx(btn, 'max-sm:hidden', ch.solo ? 'border-transparent bg-warn text-bg' : 'border-line text-dim hover:text-text')} aria-pressed={ch.solo} aria-label={`Solo ${name}`} title="Solo" onClick={() => { useStudio.getState().setOriginal(false); channel(stem, { solo: !ch.solo }) }}>S</button>}
          <button type="button" disabled={!stats?.n || !audio} className={clsx(btn, 'disabled:opacity-35 max-sm:hidden', ch.synth ? 'border-transparent bg-text text-bg' : 'border-line text-dim enabled:hover:text-text')} aria-pressed={ch.synth} aria-label={`Play detected notes for ${name}`} title={ch.synth ? 'Playing the detected notes. Click for the recording.' : 'Playing the recording. Click for the detected notes.'} onClick={() => { useStudio.getState().setOriginal(false); channel(stem, { synth: !ch.synth, both: false }) }}>{ch.synth ? <Music2 size={13} /> : <AudioLines size={13} />}</button>
        </div>
        <div className="flex items-center gap-2 max-sm:hidden [@media(max-height:800px)]:hidden">
          <span className="tight num min-w-0 flex-1 truncate text-[11.5px] text-dim" title={info?.instruments.length ? `Sounds like: ${info.instruments.map((i) => `${i.label} ${pct(i.score)}`).join(', ')}` : status}>{status}</span>
          <input type="range" min={0} max={1.5} step={0.01} value={ch.gain} onChange={(e) => channel(stem, { gain: +e.target.value })} onDoubleClick={() => channel(stem, { gain: 1 })} aria-label={`${name} volume`} title={`Volume ${pct(ch.gain)}`} className="w-16 shrink-0" />
        </div>
      </div>
      <div className="absolute inset-x-[3px] bottom-0 h-[2px]"><div ref={meter} className="h-full origin-left scale-x-0" style={{ background: STEM_COLOR[stem] }} /></div>
    </div>
  )
}

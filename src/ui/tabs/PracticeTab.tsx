import { Play } from 'lucide-react'
import { bisect } from '../../engine/dsp/util'
import { STEMS } from '../../engine/types'
import { PRESETS, audition } from '../../audio/synth'
import { player } from '../../audio/player'
import { useSettings } from '../../state/settings'
import { useStudio } from '../../state/studio'
import { Button, Check, Panel, Segmented, Select } from '../controls'
import { useLoop, useRate } from '../hooks'
import { RATES } from '../Transport'
import { STEM_NAME, time } from '../theme'

export function PracticeTab() {
  const p = useStudio((s) => s.project)!
  const { focus, channels, metronome, setMetronome, channel, setOriginal, original, audioReady, stemsReady, selection } = useStudio()
  const settings = useSettings()
  const loop = useLoop(), rate = useRate()
  const a = p.analysis!
  const ch = channels[focus]
  const name = p.stemNames[focus] ?? STEM_NAME[focus]
  const db = a.rhythm.downbeats
  const alone = ch.solo && STEMS.every((s) => s === focus || !channels[s].solo)
  const bars = (n: number) => { const i = Math.max(0, bisect(db, player.position + 0.01)), s = db[i] ?? 0; player.setLoop({ start: s, end: db[i + n] ?? p.meta.duration }); player.seek(s) }
  const nudge = (d: number) => {
    if (!loop) return
    const i = bisect(db, loop.start + 0.01), j = bisect(db, loop.end + 0.01)
    const start = db[i + d], end = db[j + d] ?? (d > 0 ? undefined : db.at(-1))
    if (start !== undefined && end !== undefined && end > start) { player.setLoop({ start, end }); player.seek(start) }
  }
  const mode = ch.synth ? (ch.both ? 'both' : 'notes') : 'rec'
  const chosen = a.notes.filter((n) => selection.has(n.id))
  const canStem = audioReady && (stemsReady || p.source !== 'mix')
  return (
    <>
      <Panel title={`Listen to ${name}`}>
        <Segmented label="What to hear" className="w-full" value={mode} onChange={(m) => { setOriginal(false); channel(focus, { synth: m !== 'rec', both: m === 'both', mute: false }) }}
          options={[...(audioReady ? [{ value: 'rec' as const, label: 'Recording' }] : []), { value: 'notes' as const, label: 'Detected notes' }, ...(audioReady ? [{ value: 'both' as const, label: 'Both' }] : [])]} />
        <p className="mt-2 text-dim">Switch while it plays to check the notes against the recording.</p>
        {focus !== 'drums' && <label className="mt-3 flex items-center justify-between gap-2"><span className="text-dim">Sound for detected notes</span><Select label="Instrument sound" className="w-36" value={settings.presets[focus]} options={PRESETS.map((x) => ({ value: x.id, label: x.name }))} onChange={(v) => settings.set({ presets: { ...settings.presets, [focus]: v } })} /></label>}
        <label className="mt-3 flex items-center justify-between gap-2"><span className="text-dim">Notes volume</span><input type="range" min={0} max={1} step={0.01} value={ch.synthGain} onChange={(e) => channel(focus, { synthGain: +e.target.value })} className="w-36" /></label>
        {p.source === 'mix' && canStem && <div className="mt-3 grid gap-1.5">
          <Check label={`Only ${name}`} checked={alone && !original} onChange={(v) => { setOriginal(false); for (const s of STEMS) channel(s, { solo: v && s === focus, ...(s === focus ? { mute: false } : {}) }) }} />
          <Check label={`Everything but ${name}, so you can play it`} checked={ch.mute && !original} onChange={(v) => { setOriginal(false); channel(focus, { mute: v, solo: false }) }} />
        </div>}
        {original && stemsReady && <p className="mt-2 text-warn">You are hearing the original mix. <button type="button" className="underline underline-offset-2" onClick={() => setOriginal(false)}>Switch to stems</button></p>}
      </Panel>
      <Panel title="Speed"><Segmented label="Speed" className="num w-full" value={rate} onChange={(r) => player.setRate(r)} options={RATES.map((r) => ({ value: r, label: `${r}×` }))} /><p className="mt-2 text-dim">The pitch stays the same.</p>
        <div className="mt-2"><Check label="Metronome on the detected beats" checked={metronome} onChange={setMetronome} /></div></Panel>
      <Panel title="Loop">
        {loop ? <p className="num mb-2">{time(loop.start, true)} to {time(loop.end, true)}</p> : <p className="mb-2 text-dim">Drag across a waveform or the ruler to loop any passage.</p>}
        <div className="flex flex-wrap gap-1.5">
          {db.length > 2 && [1, 2, 4, 8].map((n) => <Button key={n} onClick={() => bars(n)}>{n} {n === 1 ? 'bar' : 'bars'}</Button>)}
          {db.length > 2 && loop && <><Button onClick={() => nudge(-1)}>Bar back</Button><Button onClick={() => nudge(1)}>Bar forward</Button></>}
          <Button disabled={!loop} onClick={() => player.setLoop({ start: player.position, end: loop!.end })}>Start here</Button>
          <Button disabled={!loop} onClick={() => player.setLoop({ start: loop!.start, end: player.position })}>End here</Button>
          <Button disabled={!loop} onClick={() => player.setLoop(null)}>Clear</Button>
        </div>
      </Panel>
      {focus !== 'drums' && <Panel title="Selected notes">
        <p className="mb-2 text-dim">{chosen.length ? `${chosen.length} selected.` : 'Drag across empty space in the roll to select a phrase.'}</p>
        <div className="flex flex-wrap gap-1.5">
          <Button disabled={!chosen.length} onClick={() => void audition(chosen, settings.presets[focus]).catch(() => {})}><Play size={14} />Hear phrase</Button>
          <Button disabled={!chosen.length} onClick={() => void audition(slow(chosen), settings.presets[focus]).catch(() => {})}>Half speed</Button>
          <Button disabled={!chosen.length} onClick={() => { const s = Math.min(...chosen.map((n) => n.start)), e = Math.max(...chosen.map((n) => n.end)); player.setLoop({ start: s, end: e }); player.seek(s) }}>Loop it</Button>
        </div>
      </Panel>}
    </>
  )
}
const slow = <N extends { start: number; end: number }>(ns: N[]) => ns.map((n) => ({ ...n, start: n.start * 2, end: n.end * 2 }))

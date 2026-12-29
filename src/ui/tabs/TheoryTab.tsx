import { useMemo, useState } from 'react'
import type { KeyInfo } from '../../engine/types'
import { DRUM_LABEL, DRUM_ORDER } from '../../engine/drums/drums'
import { chordName, romanNumeral, inversion } from '../../engine/theory/chords'
import { doPitchClass, keyName, pcName, relativeKey, scaleOf, solfege } from '../../engine/theory/solfege'
import { player } from '../../audio/player'
import { audition } from '../../audio/synth'
import { chordTones } from '../../engine/theory/chords'
import { useSettings } from '../../state/settings'
import { useStudio } from '../../state/studio'
import { Bar, Button, Panel, Row, Select } from '../controls'
import { chordAt, useKeyAt, usePosition } from '../hooks'
import { STEM_COLOR, degreeColor, pct, time } from '../theme'
import clsx from 'clsx'

const ALL_KEYS: KeyInfo[] = (['major', 'minor'] as const).flatMap((mode) => Array.from({ length: 12 }, (_, tonic) => ({ tonic, mode })))
const id = (k: KeyInfo) => `${k.tonic}-${k.mode}`
const SUB = { quarter: 'Quarter notes', eighth: 'Eighth notes', sixteenth: 'Sixteenth notes', triplet: 'Triplets', swing: 'Swung eighths' }
const loopTo = (s: { start: number; end: number }) => { player.setLoop({ start: s.start, end: s.end }); player.seek(s.start) }

export function TheoryTab() {
  const p = useStudio((s) => s.project)!
  const { patch, retime } = useStudio.getState()
  const { solfege: sol, presets } = useSettings()
  const keyAt = useKeyAt()
  const t = usePosition(6)
  const a = p.analysis!
  const key = p.keyOverride ?? a.key.best
  const now = keyAt(t)
  const chord = chordAt(a.chords, t)
  const max = Math.max(...a.key.pitchClasses, 0.01)
  const [all, setAll] = useState(false)
  const chords = useMemo(() => a.chords.filter((c) => c.root >= 0), [a.chords])
  const progression = useMemo(() => {
    const m = new Map<string, { roman: string; n: number; secs: number }>()
    for (const c of chords) { const r = romanNumeral(c, keyAt(c.start)), e = m.get(r) ?? { roman: r, n: 0, secs: 0 }; e.n++; e.secs += c.end - c.start; m.set(r, e) }
    return [...m.values()].sort((x, y) => y.secs - x.secs).slice(0, 6)
  }, [chords, keyAt])
  return (
    <>
      <Panel title="Key" aside={p.keyOverride && <Button variant="quiet" className="h-6 px-1.5" onClick={() => patch({ keyOverride: null })}>Use detected key</Button>}>
        <div className="mb-1 text-[22px] leading-tight font-bold">{keyName(key)}</div>
        <p className="mb-2 text-dim">{p.keyOverride ? `Set by you. Detected: ${keyName(a.key.best)}.` : `${pct(a.key.best.confidence)} confidence. Relative: ${keyName(relativeKey(key))}.`}</p>
        <label className="flex items-center justify-between gap-2"><span className="text-dim">Change key</span>
          <Select label="Key" className="w-36" value={id(key)} options={ALL_KEYS.map((k) => ({ value: id(k), label: keyName(k) }))} onChange={(v) => { const [x, m] = v.split('-'); patch({ keyOverride: { tonic: +x, mode: m as KeyInfo['mode'] } }) }} /></label>
        {!p.keyOverride && <div className="mt-2.5"><p className="mb-1 text-faint">Next best matches</p><div className="flex flex-wrap gap-1.5">{a.key.alternatives.slice(0, 3).map((k) => <Button key={id(k)} className="h-7 px-2" onClick={() => patch({ keyOverride: { tonic: k.tonic, mode: k.mode } })}>{keyName(k)} <span className="num text-faint">{k.confidence < 0.01 ? 'under 1%' : pct(k.confidence)}</span></Button>)}</div></div>}
        {!p.keyOverride && a.key.regions.length > 1 && (
          <ul className="mt-3">{a.key.regions.map((r) => <li key={r.start}><button type="button" onClick={() => loopTo(r)} className="flex w-full justify-between py-0.5 hover:text-white"><span>{keyName(r)}</span><span className="num text-dim">{time(r.start)} to {time(r.end)}</span></button></li>)}</ul>
        )}
        {Math.abs(a.key.tuningCents) >= 8 && <p className="mt-2 text-dim">The recording is tuned {Math.abs(Math.round(a.key.tuningCents))} cents {a.key.tuningCents > 0 ? 'sharp' : 'flat'} of A 440.</p>}
      </Panel>
      <Panel title="Do Re Mi in this key">
        <div className="grid grid-cols-7 gap-1">
          {scaleOf(now, sol).map((s) => (
            <button key={s.pc} type="button" onClick={() => void audition([{ midi: 60 + s.pc, start: 0, end: 0.7, velocity: 95 }], 'piano').catch(() => {})} className="rounded-[4px] bg-raised py-1.5 text-center hover:bg-[#30343a]">
              <span className="block font-bold" style={{ color: degreeColor(s.pc, doPitchClass(now, sol)) }}>{s.solfege}</span><span className="tight block text-dim">{s.name}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 mb-1 text-faint">How much each pitch is heard</p>
        <div className="flex h-24 items-end gap-1">
          {a.key.pitchClasses.map((_, i) => {
            const pc = (doPitchClass(key, sol) + i) % 12, v = a.key.pitchClasses[pc]
            return <div key={pc} className="flex h-full flex-1 flex-col justify-end text-center" title={`${pcName(pc, key)} (${solfege(pc, key, sol)}): ${pct(v)}`}><div style={{ height: `${(v / max) * 100}%`, background: degreeColor(pc, doPitchClass(key, sol)) }} className="min-h-px rounded-t-[2px]" /><span className="tight mt-1 text-[10.5px] text-dim">{pcName(pc, key)}</span></div>
          })}
        </div>
      </Panel>
      <Panel title="Chords">
        {chords.length ? (
          <>
            <div className="mb-2 flex min-h-10 items-baseline gap-2">{chord && chord.root >= 0 ? <><span className="text-[22px] font-bold">{chordName(chord, now)}</span><span className="text-dim">{romanNumeral(chord, now)}, {inversion(chord)}</span></> : <span className="text-dim">No chord here</span>}</div>
            <p className="mb-1 text-faint">Most used</p>
            <ul className="mb-3 flex flex-wrap gap-x-3 gap-y-0.5">{progression.map((x) => <li key={x.roman}><span className="font-semibold">{x.roman}</span> <span className="num text-dim">{x.n}×</span></li>)}</ul>
            <ol>
              {(all ? chords : chords.slice(0, 12)).map((c) => (
                <li key={c.start}><button type="button" onClick={() => { player.seek(c.start); void audition(chordTones(c).map((q, i) => ({ midi: 48 + c.root + ((q - c.root + 12) % 12) + (i > 3 ? 12 : 0), start: 0, end: 0.9, velocity: 80 })), presets.piano).catch(() => {}) }}
                  className={clsx('grid w-full grid-cols-[3rem_1fr_3rem_2.5rem] py-0.5 text-left hover:text-white', chord === c && 'font-semibold text-white')}><span className="num text-faint">{time(c.start)}</span><span>{chordName(c, keyAt(c.start))}</span><span className="text-dim">{romanNumeral(c, keyAt(c.start))}</span><span className="num text-right text-faint">{pct(c.confidence)}</span></button></li>
              ))}
            </ol>
            {chords.length > 12 && <Button variant="quiet" className="mt-1 -ml-3" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${chords.length}`}</Button>}
          </>
        ) : <p className="text-dim">No chords were found.</p>}
      </Panel>
      <Panel title="Scales that fit">
        <ul className="grid gap-1.5">{a.scales.slice(0, 4).map((s) => <li key={`${s.id}${s.tonic}`}><div className="flex justify-between"><span>{pcName(s.tonic, a.key.best)} {s.name}</span><span className="num text-dim">{pct(s.coverage)} of notes</span></div><Bar value={s.coverage} label={s.name} /></li>)}</ul>
      </Panel>
      <Panel title="Rhythm">
        {a.rhythm.beats.length > 1 ? (
          <dl>
            <Row k="Tempo">{a.rhythm.bpm.toFixed(1)} BPM</Row>
            <Row k="Time signature">{a.rhythm.beatsPerBar}/{a.rhythm.beatUnit} ({pct(a.rhythm.meterConfidence)})</Row>
            <Row k="Steadiness">{pct(a.rhythm.stability)}</Row>
            <Row k="Bars">{a.rhythm.downbeats.length}</Row>
            <Row k="Smallest regular division">{SUB[a.rhythm.subdivision]}</Row>
            <div className="mt-2 flex items-center justify-between gap-2"><span className="text-dim">Feels wrong?</span><span className="flex gap-1.5"><Button className="h-7 px-2" disabled={a.rhythm.beatsPerBar % 2 > 0} onClick={() => retime(0.5)}>Half time</Button><Button className="h-7 px-2" disabled={a.rhythm.beatsPerBar > 6} onClick={() => retime(2)}>Double time</Button></span></div>
            {a.rhythm.source === 'dsp' && <p className="mt-1 text-warn">Beats come from a simpler method because the beat model could not run.</p>}
          </dl>
        ) : <p className="text-dim">No steady beat was found.</p>}
      </Panel>
      {!!a.drums.length && (
        <Panel title="Drum patterns">
          {!a.drumAnalysis.patterns.length && <p className="text-dim">No bar pattern repeats closely enough to list.</p>}
          {a.drumAnalysis.patterns.slice(0, 3).map((d, i) => (
            <div key={d.id} className="mb-3">
              <div className="mb-1 flex justify-between"><span>Pattern {i + 1}</span><button type="button" className="text-dim underline decoration-line underline-offset-2 hover:text-text" onClick={() => { const b = d.bars[0], db = a.rhythm.downbeats; loopTo({ start: db[b], end: db[b + 1] ?? p.meta.duration }) }}>{d.bars.length} bars, first at {d.bars[0] + 1}</button></div>
              <div className="grid gap-0.5">{DRUM_ORDER.filter((c) => d.grid[c]?.some(Boolean)).map((c) => (
                <div key={c} className="flex items-center gap-1"><span className="tight w-14 text-dim">{DRUM_LABEL[c]}</span><div className="flex flex-1 gap-px">{d.grid[c]!.map((v, s) => <span key={s} className={clsx('h-3 flex-1 rounded-[1px]', s % 4 === 0 && s > 0 && 'ml-0.5')} style={{ background: v ? STEM_COLOR.drums : '#25282b', opacity: v ? 0.45 + (0.55 * v) / 127 : 1 }} />)}</div></div>
              ))}</div>
            </div>
          ))}
          {!!a.drumAnalysis.fills.length && <><p className="mb-1 text-faint">Likely fills</p><div className="flex flex-wrap gap-1.5">{a.drumAnalysis.fills.map((f) => <Button key={f.bar} className="h-7 px-2" onClick={() => loopTo(f)}>Bar {f.bar + 1}</Button>)}</div></>}
        </Panel>
      )}
      <Panel title="Sections">
        {a.sections.length ? <><p className="mb-1.5 text-dim">Estimated from repetition, loudness and vocals. Names are a guess.</p>
          <ul>{a.sections.map((s) => <li key={s.start}><button type="button" onClick={() => loopTo(s)} className="flex w-full justify-between py-0.5 hover:text-white"><span>{s.label}</span><span className="num text-dim">{time(s.start)} to {time(s.end)}</span></button></li>)}</ul></> : <p className="text-dim">The song is too short or too even to split into sections.</p>}
      </Panel>
    </>
  )
}

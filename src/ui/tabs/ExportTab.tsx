import { useState } from 'react'
import { STEMS, type StemId } from '../../engine/types'
import { chordRows, noteRows, toCsv, wavFile, barPosition } from '../../engine/io/exporters'
import { PROGRAM, writeMidi } from '../../engine/io/midi'
import { keyName } from '../../engine/theory/solfege'
import { DRUM_LABEL } from '../../engine/drums/drums'
import { RATE } from '../../audio/decode'
import { useSettings } from '../../state/settings'
import { session, useStudio } from '../../state/studio'
import { safeName, saveBlob, writeProject } from '../../state/projectFile'
import { Button, Check, Notice, Panel } from '../controls'
import { useKeyAt } from '../hooks'
import { STEM_NAME, bytes } from '../theme'

export function ExportTab() {
  const p = useStudio((s) => s.project)!
  const settings = useSettings()
  const keyAt = useKeyAt()
  const [withAudio, setWithAudio] = useState(true)
  const [busy, setBusy] = useState(''), [error, setError] = useState('')
  const a = p.analysis!
  const base = safeName(p.name)
  const nm = (s: StemId) => p.stemNames[s] ?? STEM_NAME[s]
  const has = (s: StemId) => (s === 'drums' ? a.drums.length > 0 : a.notes.some((n) => n.stem === s))
  const parts = STEMS.filter(has)
  const run = async (id: string, f: () => void | Promise<void>) => {
    setBusy(id); setError('')
    await new Promise((r) => setTimeout(r, 20))
    try { await f() } catch (e) { setError(`Export failed: ${e instanceof Error ? e.message : String(e)}`) }
    setBusy('')
  }
  const midi = (ids: readonly StemId[], suffix = '') => {
    const data = writeMidi(ids.map((s) => ({ stem: s, name: nm(s), program: PROGRAM[s], ...(s === 'drums' ? { drums: a.drums } : { notes: a.notes.filter((n) => n.stem === s) }), bends: settings.midiBends })), { title: p.name, beats: a.rhythm.beats, beatsPerBar: a.rhythm.beatsPerBar, beatUnit: a.rhythm.beatUnit, bpm: a.rhythm.bpm })
    return saveBlob(new Blob([data as BlobPart], { type: 'audio/midi' }), `${base}${suffix}.mid`)
  }
  const rows = () => noteRows(a.notes, keyAt, settings.solfege, a.rhythm.beats, (n) => nm(n.stem))
  const fullJson = () => {
    const names = rows(), chords = chordRows(a.chords, keyAt, a.rhythm.beats)
    return JSON.stringify({
      title: p.name, keyInUse: keyName(p.keyOverride ?? a.key.best), keySetByUser: !!p.keyOverride, solfegeSettings: settings.solfege, audio: p.meta, ...a,
      notes: a.notes.map((n, i) => ({ ...n, name: names[i].note, solfege: names[i].solfege, degree: names[i].degree, position: names[i].position })),
      chords: a.chords.map((c, i) => ({ ...c, name: chords[i].chord, position: chords[i].position })),
    }, null, 1)
  }
  const drums = () => a.drums.map((d) => ({ drum: DRUM_LABEL[d.cls], midi: d.gm, time: +d.time.toFixed(3), position: barPosition(d.time, a.rhythm.beats), velocity: d.velocity, confidence: +d.confidence.toFixed(3) }))
  const csv = (r: object[], what: string) => saveBlob(new Blob(['\ufeff', toCsv(r)], { type: 'text/csv;charset=utf-8' }), `${base} ${what}.csv`)
  const tracks = [...session.audio].filter(([k]) => k !== 'mix')
  const total = [...session.audio.values()].reduce((s, t) => s + t.l.byteLength * 2, 0)
  return (
    <>
      <Panel title="MIDI">
        <Button variant="primary" className="w-full" disabled={!parts.length || !!busy} onClick={() => run('midi', () => midi(parts))}>All parts, one track each</Button>
        <div className="mt-2 flex flex-wrap gap-1.5">{parts.map((s) => <Button key={s} disabled={!!busy} onClick={() => run('midi', () => midi([s], ` - ${safeName(nm(s))}`))}>{nm(s)}</Button>)}</div>
        <div className="mt-3"><Check label="Include slides, bends and vibrato as pitch bend" checked={settings.midiBends} onChange={(v) => settings.set({ midiBends: v })} /></div>
        <p className="mt-2 text-dim">Bars line up with the detected tempo. Drums use the General MIDI kit.</p>
      </Panel>
      <Panel title="Audio stems">
        {tracks.length ? <><p className="mb-2 text-dim">Stereo WAV, 16-bit, 44.1 kHz.</p>
          <div className="flex flex-wrap gap-1.5">{tracks.map(([k, t]) => <Button key={k} disabled={!!busy} onClick={() => run(k, () => saveBlob(wavFile(t, RATE), `${base} - ${safeName(nm(k as StemId))}.wav`))}>{busy === k ? 'Saving' : nm(k as StemId)}</Button>)}</div></>
          : <p className="text-dim">{p.quick ? 'This song was read as a whole. To get a track per instrument, use Analyse again and split it.' : p.source === 'mix' ? 'The separated audio is not stored with this project. Analyse the song again to create it.' : 'This project holds one instrument, so there are no stems to export.'}</p>}
      </Panel>
      <Panel title="Tables and data">
        <div className="flex flex-wrap gap-1.5">
          <Button disabled={!a.notes.length || !!busy} onClick={() => run('n', () => csv(rows(), 'notes'))}>Notes CSV</Button>
          <Button disabled={!a.chords.length || !!busy} onClick={() => run('c', () => csv(chordRows(a.chords, keyAt, a.rhythm.beats), 'chords'))}>Chords CSV</Button>
          <Button disabled={!a.drums.length || !!busy} onClick={() => run('d', () => csv(drums(), 'drums'))}>Drums CSV</Button>
          <Button disabled={!!busy} onClick={() => run('j', () => saveBlob(new Blob([fullJson()], { type: 'application/json' }), `${base}.json`))}>Full analysis JSON</Button>
        </div>
        <p className="mt-2 text-dim">Times are in seconds. Your corrections are included and marked.</p>
      </Panel>
      <Panel title="Project file">
        <Check label={total ? `Include audio (${bytes(total)})` : 'No audio is stored with this project'} checked={withAudio && !!total} onChange={setWithAudio} />
        <Button className="mt-2 w-full" disabled={!!busy} onClick={() => run('p', () => saveBlob(writeProject(p, withAudio ? session.audio : new Map()), `${base}.dorello`))}>{busy === 'p' ? 'Saving' : 'Save project file'}</Button>
        <p className="mt-2 text-dim">Open it later from the library, on this or another computer.</p>
      </Panel>
      {error && <div className="p-4"><Notice tone="bad">{error}</Notice></div>}
    </>
  )
}

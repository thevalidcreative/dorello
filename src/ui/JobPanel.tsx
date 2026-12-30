import { Check as Tick } from 'lucide-react'
import { useEffect, useState } from 'react'
import { MODELS } from '../engine/models/registry'
import { cancelJob, startJob, useJob } from '../state/job'
import { useStudio } from '../state/studio'
import { desktop } from '../platform/desktop'
import { useQueue } from '../state/queue'
import { Bar, Button, Notice } from './controls'
import { bytes, pct, time } from './theme'

export function JobPanel() {
  const j = useJob()
  const p = useStudio((s) => s.project)!
  const stems = useStudio((s) => s.stemsReady)
  const audio = useStudio((s) => s.audioReady)
  const [, tick] = useState(0)
  useEffect(() => { if (!j.running) return; const id = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(id) }, [j.running])
  const queued = useQueue((s) => s.items.find((x) => x.projectId === p.id && (x.state === 'working' || x.state === 'waiting')))
  if (queued && !j.running) return <div className="flex flex-1 items-center justify-center p-6"><div className="w-full max-w-md"><h2 className="mb-2 text-[18px] font-bold">The queue is working on this song</h2><p className="mb-3 text-dim">{queued.step}. The notes appear here when it is finished.</p><Bar value={queued.fraction} label="Progress" /></div></div>
  if (!j.running) return (
    <div className="flex flex-1 items-center justify-center overflow-y-auto p-6">
      <div className="max-w-md">
        <h2 className="mb-2 text-[18px] font-bold">{j.error ? 'The analysis stopped' : 'This song is not analysed yet'}</h2>
        {j.error ? <div className="mb-4"><Notice tone="bad">{j.error}</Notice></div> : <p className="mb-4 text-dim">{audio ? 'You can listen now. Start the analysis to see the notes, key and chords.' : 'The audio for this project is no longer stored. Import the song again to analyse it.'}</p>}
        {j.error && <p className="mb-4 text-dim">{stems ? 'The separated stems are safe, so trying again continues from there.' : desktop ? 'The recording itself is safe in your library.' : 'If memory is the problem, close other tabs or try a shorter excerpt.'}</p>}
        {audio && <Button variant="primary" onClick={() => void startJob()}>{j.error ? 'Try again' : 'Analyse'}</Button>}
        {audio && !stems && p.source === 'mix' && !p.quick && <div className="mt-4"><Button onClick={() => void startJob({ quick: true })}>Analyse without splitting</Button><p className="mt-1.5 text-dim">Finds the key, chords, beat, drums and notes with far less memory.</p></div>}
      </div>
    </div>
  )
  const now = performance.now()
  const sep = j.stages.find((s) => s.id === 'separate')
  const left = sep && sep.fraction > 0.04 && sep.fraction < 1 && j.inferAt ? ((now - j.inferAt) / 1000) * (1 / sep.fraction - 1) : null
  return (
    <div className="flex-1 overflow-y-auto p-6" aria-live="polite">
      <div className="mx-auto max-w-lg">
        <div className="mb-4 flex items-start justify-between gap-4">
          <div><h2 className="text-[18px] font-bold">Analysing {p.name}</h2><p className="num text-dim">{time((now - j.startedAt) / 1000)} elapsed. You can listen while this runs; keep the {desktop ? 'window' : 'tab'} open.</p></div>
          <Button onClick={cancelJob}>Cancel</Button>
        </div>
        <ul className="grid gap-2.5">
          {j.stages.map((s) => {
            const done = s.fraction >= 1
            return (
              <li key={s.id}>
                <div className="flex justify-between"><span className={done || s.fraction > 0 || (s.id === 'separate' && (j.download || j.preparing)) ? '' : 'text-faint'}>{s.label}</span><span className="num text-dim">{done ? <Tick size={15} aria-label="Done" /> : s.fraction > 0 ? pct(s.fraction) : ''}</span></div>
                {!done && s.fraction > 0 && <div className="mt-1"><Bar value={s.fraction} label={s.label} /></div>}
                {s.id === 'separate' && !done && <p className="num mt-1 text-dim">{j.download ? '' : j.preparing ? 'Loading the separation model into memory' : left !== null ? `About ${left < 60 ? `${Math.max(1, Math.round(left))} s` : `${Math.round(left / 60)} min`} left for this step` : ''}</p>}
              </li>
            )
          })}
        </ul>
        {j.download && <div className="mt-5"><div className="num mb-1 flex justify-between"><span>Downloading {MODELS[j.download.model].name}</span><span className="text-dim">{bytes(j.download.loaded)} of {bytes(j.download.total)}</span></div><Bar value={j.download.loaded / j.download.total} label="Model download" /><p className="mt-1 text-dim">This happens once. The model stays {desktop ? 'on this computer' : 'in this browser'} for next time.</p></div>}
        {j.notes.map((n) => <div key={n} className="mt-3"><Notice>{n}</Notice></div>)}
      </div>
    </div>
  )
}

import { CircleAlert, Check as Tick, Plus, RotateCcw, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { clearFinished, dequeue, enqueue, retry, useQueue, type QueueItem } from '../state/queue'
import { Bar, Button, IconButton, Notice, Segmented } from '../ui/controls'
import { Shell } from '../ui/Shell'

export default function Queue() {
  const items = useQueue((s) => s.items)
  const [whole, setWhole] = useState(false), [refused, setRefused] = useState<string[]>([])
  const input = useRef<HTMLInputElement>(null)
  const done = items.filter((x) => x.state === 'done').length
  return (
    <Shell>
      <div className="mt-8 mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[26px] font-bold">Queue</h1>
        <div className="flex gap-2">
          {done > 0 && <Button variant="quiet" onClick={clearFinished}>Clear finished</Button>}
          <Button onClick={() => input.current?.click()}><Plus size={15} />Add songs</Button>
        </div>
        <input ref={input} type="file" multiple accept="audio/*,.mp3,.wav,.flac,.aac,.m4a,.ogg,.opus" className="hidden" aria-label="Choose songs" onChange={(e) => { setRefused(enqueue([...(e.target.files ?? [])], whole)); e.target.value = '' }} />
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-3"><span className="text-dim">Read new songs as</span><Segmented label="Reading" value={whole ? 'whole' : 'mix'} onChange={(v) => setWhole(v === 'whole')} options={[{ value: 'mix', label: 'Split into instruments' }, { value: 'whole', label: 'Whole song' }]} /></div>
      {!!refused.length && <div className="mb-4"><Notice tone="bad">{refused.length === 1 ? `${refused[0]} is not an audio file.` : `${refused.length} files are not audio: ${refused.join(', ')}`}</Notice></div>}
      {!items.length ? <p className="border-t border-line py-10 text-dim">Add as many songs as you like. They are analysed one after another and appear in your <Link to="/library" className="text-text underline underline-offset-4">library</Link>.</p> : (
        <>
          <p className="num mb-3 text-dim" role="status">{done} of {items.length} finished</p>
          <ul className="border-t border-line">{items.map((x) => <Item key={x.key} x={x} />)}</ul>
        </>
      )}
    </Shell>
  )
}
function Item({ x }: { x: QueueItem }) {
  const label = { waiting: 'Waiting', working: x.step, done: 'Finished', failed: x.error }[x.state]
  return (
    <li className="flex min-h-16 items-center gap-4 border-b border-line py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-4">
          {x.state === 'done' ? <Link to={`/studio/${x.projectId}`} className="truncate text-[15px] font-semibold hover:text-white">{x.name}</Link> : <span className="truncate text-[15px] font-semibold">{x.name}</span>}
          <span className={`num flex shrink-0 items-center gap-1.5 ${x.state === 'failed' ? 'text-bad' : 'text-dim'}`}>{x.state === 'done' && <Tick size={15} aria-hidden />}{x.state === 'failed' && <CircleAlert size={15} aria-hidden />}{x.state === 'failed' ? 'Failed' : label}</span>
        </div>
        {x.state === 'working' && <div className="mt-2"><Bar value={x.fraction} label={`Progress of ${x.name}`} /></div>}
        {x.state === 'failed' && <p className="mt-1 text-dim">{x.error}</p>}
      </div>
      {x.state === 'failed' && <IconButton label={`Try ${x.name} again`} onClick={() => retry(x.key)}><RotateCcw size={15} /></IconButton>}
      <IconButton label={x.state === 'working' ? `Stop ${x.name}` : `Remove ${x.name} from the queue`} onClick={() => dequeue(x.key)}><X size={15} /></IconButton>
    </li>
  )
}

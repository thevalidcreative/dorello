import { canShare } from '../audio/shared'
import { FolderOpen, FolderSearch, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { keyName } from '../engine/theory/solfege'
import { desktop, reveal } from '../platform/desktop'
import * as db from '../state/db'
import { cancelJob, useJob } from '../state/job'
import { openProject } from '../state/importSong'
import { readProject } from '../state/projectFile'
import { useStudio } from '../state/studio'
import type { Project } from '../state/types'
import { Button, IconButton, Notice } from '../ui/controls'
import { Shell } from '../ui/Shell'
import { bytes, time } from '../ui/theme'

export default function Library() {
  const [list, setList] = useState<Project[] | null>(null)
  const [use, setUse] = useState<{ usage: number; quota: number; folder?: string } | null>(null)
  const [error, setError] = useState(''), [ask, setAsk] = useState<Project | null>(null), [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null), dialog = useRef<HTMLDialogElement>(null)
  const nav = useNavigate()
  const load = () => { void db.listProjects().then(setList, (e) => { setList([]); setError(`Saved projects can't be read: ${e instanceof Error ? e.message : e}. ${desktop ? '' : 'Private windows may block storage.'}`) }); void db.storageUse().then(setUse) }
  useEffect(load, [])
  useEffect(() => { if (ask) dialog.current?.showModal() }, [ask])
  const open = async (f?: File) => {
    if (!f) return
    setBusy(true); setError('')
    try { const p = await readProject(f, canShare); await openProject(p.project, p.audio); nav(`/studio/${p.project.id}`) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const remove = async (p: Project) => {
    dialog.current?.close()
    if (useStudio.getState().project?.id === p.id) { if (useJob.getState().running) cancelJob(); useStudio.getState().close() }
    try { await db.deleteProject(p.id) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    load()
  }
  return (
    <Shell>
      <div className="mt-8 mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[26px] font-bold">Library</h1>
        <Button disabled={busy} onClick={() => file.current?.click()}><FolderOpen size={15} />{busy ? 'Opening' : 'Open project file'}</Button>
        <input ref={file} type="file" accept=".dorello,.dorelo,.solfa" className="hidden" aria-label="Choose a project file" onChange={(e) => { void open(e.target.files?.[0]); e.target.value = '' }} />
      </div>
      {error && <div className="mb-4"><Notice tone="bad">{error}</Notice></div>}
      {list && !list.length && !error && <div className="border-t border-line py-10"><p className="mb-3 text-dim">Songs you import are kept here, on this device.</p><Link to="/" className="inline-flex h-8 items-center rounded-[5px] bg-text px-3 font-medium text-bg hover:bg-white">Import a song</Link></div>}
      {!!list?.length && (
        <ul className="border-t border-line">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-3 border-b border-line">
              <Link to={`/studio/${p.id}`} className="grid min-w-0 flex-1 grid-cols-[1fr_auto] items-center gap-x-6 py-3 hover:text-white md:grid-cols-[1.6fr_1fr_1.1fr_6rem]">
                <span className="truncate text-[15px] font-semibold">{p.name}</span>
                <Mini peaks={p.overview} />
                <span className="num truncate text-dim max-md:col-span-2">{p.analysis ? `${keyName(p.keyOverride ?? p.analysis.key.best)}, ${p.analysis.rhythm.beats.length > 1 ? `${Math.round(p.analysis.rhythm.bpm)} BPM, ` : ''}${time(p.meta.duration)}` : `Not analysed, ${time(p.meta.duration)}`}</span>
                <span className="num text-right text-faint max-md:hidden">{p.audioBytes ? bytes(p.audioBytes) : 'No audio'}</span>
              </Link>
              {desktop && <IconButton label={`Show the files of ${p.name}`} onClick={() => void reveal(p.id).catch((e: Error) => setError(e.message))}><FolderSearch size={15} /></IconButton>}
              <IconButton label={`Delete ${p.name}`} onClick={() => setAsk(p)}><Trash2 size={15} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      {use?.folder && <p className="num mt-4 text-faint">{bytes(use.usage)} in <button type="button" className="underline decoration-line underline-offset-4 hover:text-text" onClick={() => void reveal().catch((e: Error) => setError(e.message))}>{use.folder}</button></p>}
      {use && !use.folder && !!list?.length && <p className="num mt-4 text-faint">{bytes(use.usage)} of browser storage in use, including downloaded models.</p>}
      <dialog ref={dialog} onClose={() => setAsk(null)} aria-labelledby="del" className="m-auto w-96 max-w-[calc(100vw-2rem)] rounded-[8px] border border-line bg-panel p-5 text-text backdrop:bg-black/60">
        <h2 id="del" className="mb-2 text-[17px] font-bold">Delete {ask?.name}?</h2><p className="mb-5 text-dim">{desktop ? 'Its folder, with the audio, notes and corrections, goes to the bin. You can restore it from there.' : "Its audio, notes and corrections are removed from this device. This can't be undone."}</p>
        <div className="flex justify-end gap-2"><Button variant="quiet" onClick={() => dialog.current?.close()}>Keep it</Button><Button variant="danger" onClick={() => ask && void remove(ask)}>Delete</Button></div>
      </dialog>
    </Shell>
  )
}
function Mini({ peaks }: { peaks: number[] }) {
  const n = 80, max = Math.max(...peaks, 0.05)
  const d = Array.from({ length: n }, (_, i) => { const v = Math.max(...peaks.slice(Math.floor((i * peaks.length) / n), Math.floor(((i + 1) * peaks.length) / n)), 0) / max; return `M${i * 2 + 0.5} ${12 - v * 11}V${12 + v * 11}` }).join('')
  return <svg viewBox="0 0 160 24" className="h-6 w-28 text-faint md:w-40" aria-hidden><path d={d} stroke="currentColor" /></svg>
}

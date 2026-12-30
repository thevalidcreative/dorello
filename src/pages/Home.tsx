import { canShare } from '../audio/shared'
import { computer, desktop, RELEASES, type Computer } from '../platform/desktop'
import { enqueue } from '../state/queue'
import clsx from 'clsx'
import { Pause, Play, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MODELS } from '../engine/models/registry'
import { STEMS } from '../engine/types'
import { decodeFile, looksLikeAudio, toPcm, type Decoded } from '../audio/decode'
import { player } from '../audio/player'
import { capabilities, memoryEstimate, speeds, type Capabilities, isMobile } from '../state/capabilities'
import { createProject, openProject, overviewPeaks, qualityNotes } from '../state/importSong'
import { startJob, useJob } from '../state/job'
import { useSettings } from '../state/settings'
import { useStudio } from '../state/studio'
import { readProject } from '../state/projectFile'
import type { SourceMode } from '../state/types'
import { isCached } from '../workers/modelCache'
import { Button, Notice, Segmented, Select } from '../ui/controls'
import { useFrame } from '../ui/canvas'
import { usePlaying } from '../ui/hooks'
import { DemoStrip } from '../ui/DemoStrip'
import { Shell } from '../ui/Shell'
import { STEM_NAME, bytes, time } from '../ui/theme'
import { Overview } from '../ui/Preview'

export default function Home() {
  const [song, setSong] = useState<{ d: Decoded; peaks: number[] } | null>(null)
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const nav = useNavigate()
  const take = async (f: File | undefined) => {
    if (!f || busy) return
    setError('')
    const isProject = /\.(dorello|dorelo|solfa)$/i.test(f.name)
    if (!isProject && !looksLikeAudio(f)) { setError(`${f.name} is not an audio file. Use MP3, WAV, FLAC, AAC, M4A or OGG.`); return }
    setBusy(isProject ? 'Opening project' : `Reading ${f.name}`)
    try {
      if (isProject) { const p = await readProject(f, canShare); await openProject(p.project, p.audio); nav(`/studio/${p.project.id}`); return }
      const d = await decodeFile(f)
      setSong({ d, peaks: overviewPeaks(d.l, d.r) })
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy('') }
  }
  /** Several songs at once go to the queue, which only the desktop app has. */
  const choose = (f: File[]) => {
    if (!desktop || f.length < 2) { void take(f[0]); return }
    enqueue(f); nav('/queue')
  }
  const latest = useRef(choose)
  useEffect(() => { latest.current = choose })
  // The whole window accepts drops, so a near miss does not navigate away.
  useEffect(() => {
    let depth = 0
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => { if (files(e)) { depth++; setOver(true) } }
    const leave = (e: DragEvent) => { if (files(e) && --depth <= 0) { depth = 0; setOver(false) } }
    const stop = (e: DragEvent) => { if (files(e)) e.preventDefault() }
    const drop = (e: DragEvent) => { if (!files(e)) return; e.preventDefault(); depth = 0; setOver(false); latest.current([...e.dataTransfer!.files]) }
    addEventListener('dragenter', enter); addEventListener('dragleave', leave); addEventListener('dragover', stop); addEventListener('drop', drop)
    return () => { removeEventListener('dragenter', enter); removeEventListener('dragleave', leave); removeEventListener('dragover', stop); removeEventListener('drop', drop) }
  }, [])
  const demo = async () => {
    setError(''); setBusy('Loading the demo song')
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}demo/demo-in-g.mp3`)
      if (!r.ok) throw new Error('The demo song could not be loaded.')
      const d = await decodeFile(new File([await r.blob()], 'Demo in G.mp3', { type: 'audio/mpeg' }))
      setSong({ d, peaks: overviewPeaks(d.l, d.r) })
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy('') }
  }
  return (
    <Shell>
      {song ? <Prepare song={song} onBack={() => setSong(null)} /> : (
        <>
          <section className="grid items-center gap-x-14 gap-y-8 pt-10 pb-12 lg:grid-cols-[1fr_1.05fr] lg:pt-16">
            <div>
              <h1 className="max-w-[17ch] text-[34px] leading-[1.12] font-bold tracking-[-0.01em] sm:text-[42px]">See the notes in any song, in Do Re Mi</h1>
              <p className="mt-4 max-w-[46ch] text-[15px] text-dim">Upload a recording. Dorello splits it into instruments, writes down the notes, finds the key and chords, and lets you slow it down and play along. Your music never leaves this {desktop ? 'computer' : 'device'}.</p>
            </div>
            <div>
              <button type="button" disabled={!!busy} onClick={() => input.current?.click()}
                className={clsx('flex h-56 w-full flex-col items-center justify-center gap-3 rounded-[8px] border border-dashed px-6 transition-colors', over ? 'border-text bg-raised' : 'border-[#555b61] bg-panel hover:border-dim hover:bg-raised')}>
                <Upload size={24} aria-hidden />
                <span className="text-[17px] font-semibold" role="status">{busy || (over ? 'Drop to open' : desktop ? 'Drop songs here, or browse' : 'Drop a song here, or browse')}</span>
                <span className="text-dim">MP3, WAV, FLAC, AAC, M4A or OGG</span>
              </button>
              <input ref={input} type="file" multiple={desktop} className="hidden" aria-label="Choose a song" accept="audio/*,.mp3,.wav,.flac,.aac,.m4a,.ogg,.opus,.dorello,.dorelo,.solfa" onChange={(e) => { choose([...(e.target.files ?? [])]); e.target.value = '' }} />
              <p className="mt-3 text-dim">No song at hand? <button type="button" disabled={!!busy} onClick={() => void demo()} className="text-text underline decoration-faint underline-offset-4 hover:decoration-text">Use the 35-second demo</button></p>
              {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
            </div>
          </section>
          <DemoStrip />
          <section className="mt-14 grid gap-x-14 gap-y-8 md:grid-cols-2">
            <div><h2 className="mb-2 text-[18px] font-bold">What to expect</h2>
              <p className="max-w-[60ch] text-dim">Bass lines, lead melodies, tempo, key and chords usually come out well. Dense keyboard and guitar parts are harder: some notes will be missing or an octave off. Every note carries a confidence value, doubtful ones are listed for you to check, and all of them can be edited.</p></div>
            <div><h2 className="mb-2 text-[18px] font-bold">What it needs</h2>
              <p className="max-w-[60ch] text-dim">{desktop ? <>About 3 GB of free memory while a song is split, however long it is. The first split downloads a {bytes(MODELS.demucsGpu.bytes)} model and checks whether your graphics card is faster than the processor. After that, no connection is needed.</> : <>Splitting a song into instruments needs a computer with about 3 GB of free memory, and downloads a {bytes(MODELS.demucs.bytes)} model the first time. On a phone, Whole song finds the key, chords, beat, drums and notes without splitting.</>}</p>
              {!desktop && RELEASES && <p className="mt-3 max-w-[60ch] text-dim">Splitting many or long songs? The <a href={RELEASES} target="_blank" rel="noreferrer" className="text-text underline decoration-faint underline-offset-4 hover:decoration-text">desktop app</a> for Mac, Windows and Linux does it faster, takes a whole folder at once and keeps your songs as files.</p>}</div>
          </section>
        </>
      )}
    </Shell>
  )
}

function Prepare({ song, onBack }: { song: { d: Decoded; peaks: number[] }; onBack: () => void }) {
  const { d, peaks } = song
  const m = d.meta
  const nav = useNavigate()
  const [kind, setKind] = useState<'mix' | 'whole' | 'single'>(isMobile() ? 'whole' : 'mix')
  const [inst, setInst] = useState<Exclude<SourceMode, 'mix'>>('piano')
  const [cap, setCap] = useState<Capabilities | null>(null)
  const [cached, setCached] = useState<boolean | null>(null)
  const [going, setGoing] = useState(false)
  const backend = useSettings((s) => s.backend)
  const device = useSettings((s) => s.device)
  const playing = usePlaying()
  const running = useJob((s) => s.running)
  const [pc, setPc] = useState<Computer | null>(null)
  useEffect(() => { if (desktop) void computer().then(setPc) }, [])
  const gpu = !desktop && backend === 'webgpu' && !isMobile() && !!cap?.webgpu.ok
  const model = MODELS[gpu || desktop ? 'demucsGpu' : 'demucs']
  const pcm = useMemo(() => new Map([['mix', toPcm(d.l, d.r, canShare)]]), [d])
  useEffect(() => { void capabilities().then(setCap) }, [])
  useEffect(() => { if (desktop) { if (pc) setCached(pc.model) } else if (cap) void isCached(model).then(setCached) }, [cap, model, pc])
  useEffect(() => {
    // Previewing takes over the transport, so the open project is closed first. A running analysis is left alone.
    if (useJob.getState().running) return
    useStudio.getState().close()
    player.load(pcm, m.duration); player.setLevels({ mix: 1 })
    return () => player.pause()
  }, [pcm, m.duration])
  const sp = speeds()
  const rate = kind === 'mix' ? (desktop ? sp.native : gpu ? sp.webgpu : sp.wasm) : 0
  const est = sp.analysis !== undefined && rate !== undefined ? (rate + sp.analysis) * m.duration : null
  const mem = memoryEstimate(m.duration, kind === 'mix', gpu)
  const tight = cap?.memoryGB != null && cap.memoryGB < 8 && mem > cap.memoryGB * 550
  const notes = qualityNotes(m)
  const go = async () => {
    setGoing(true); player.pause()
    const id = await createProject(d, peaks, kind === 'single' ? inst : 'mix', kind === 'whole')
    nav(`/studio/${id}`)
    void startJob()
  }
  const facts = [time(m.duration), m.codec, m.bitrate && !m.lossless ? `${Math.round(m.bitrate / 1000)} kbps` : null, `${(m.sampleRate / 1000).toFixed(1)} kHz`, m.channels === 1 ? 'mono' : m.channels === 2 ? 'stereo' : `${m.channels} channels`].filter(Boolean)
  return (
    <section className="mx-auto max-w-[680px] pt-8">
      <h1 className="truncate text-[26px] font-bold">{m.title || m.fileName.replace(/\.[^.]+$/, '')}</h1>
      <p className="num text-dim">{m.artist ? `${m.artist}. ` : ''}{facts.join(', ')}</p>
      <div className="mt-5 flex items-center gap-3">
        <button type="button" aria-label={playing ? 'Pause preview' : 'Play preview'} disabled={running} onClick={() => player.toggle()} className="flex size-10 shrink-0 items-center justify-center rounded-full bg-text text-bg hover:bg-white disabled:opacity-40">{playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}</button>
        <div className="min-w-0 flex-1"><Overview peaks={peaks} duration={m.duration} /></div>
        <Clock />
      </div>
      {!!notes.length && <div className="mt-4 grid gap-2">{notes.map((n) => <Notice key={n}>{n}</Notice>)}</div>}
      <h2 className="mt-8 mb-2 text-[16px] font-semibold">How should it be read?</h2>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Reading" value={kind} onChange={setKind} options={[{ value: 'mix', label: 'Split into instruments' }, { value: 'whole', label: 'Whole song' }, { value: 'single', label: 'Solo instrument' }]} />
        {kind === 'single' && <Select label="Instrument" value={inst} onChange={setInst} options={STEMS.map((s) => ({ value: s, label: STEM_NAME[s] }))} />}
      </div>
      <p className="mt-2 text-dim">{kind === 'mix' ? `Drums, bass, vocals, guitar, keyboard and everything else each get their own notes.${isMobile() ? ' This is heavy for a phone or tablet, and the browser may stop it. Whole song is safer here.' : ''}` : kind === 'whole' ? 'Finds the key, chords, beat, drums and all the notes together. Quick, with nothing large to download.' : 'Separation is skipped, which is faster and more accurate for solo recordings.'}</p>
      <dl className="num mt-6 grid gap-1 border-y border-line py-4 [&>div]:flex [&>div]:justify-between [&_dt]:text-dim">
        {kind === 'mix' && <div><dt>Model download</dt><dd>{cached === null ? '…' : cached ? 'Already on this device' : `${bytes(model.bytes)}, once`}</dd></div>}
        <div><dt>Runs on</dt><dd>{!cap ? '…' : desktop && kind === 'mix' ? nativeDevice(device, pc) : kind === 'mix' && gpu ? `Graphics card (${cap.webgpu.name || 'WebGPU'})` : `Processor, ${cap.isolated ? Math.min(cap.threads, 8) : 1} ${cap.isolated && cap.threads > 1 ? 'threads' : 'thread'}`}</dd></div>
        <div><dt>Memory while running</dt><dd>about {(mem / 1000).toFixed(1)} GB</dd></div>
        <div><dt>Time</dt><dd>{est !== null ? `about ${est < 90 ? `${Math.max(5, Math.round(est / 5) * 5)} s` : `${Math.round(est / 60)} min`}, judging by earlier songs` : 'shown once it starts'}</dd></div>
      </dl>
      {tight && <div className="mt-4"><Notice>This device reports {cap!.memoryGB} GB of memory. The song may be too long for it; closing other tabs helps.</Notice></div>}
      {m.duration > 600 && !desktop && kind === 'mix' && <div className="mt-4"><Notice>At {time(m.duration)}, this is a long recording. Expect a long wait and high memory use.</Notice></div>}
      {cap && !cap.isolated && !desktop && <div className="mt-4"><Notice>This page is not cross-origin isolated, so only one processor thread can be used and separation will be slow.</Notice></div>}
      {running && <div className="mt-4"><Notice>Another song is being analysed. Starting this one stops it.</Notice></div>}
      <div className="mt-6 flex gap-2"><Button variant="primary" className="h-10 px-5 text-[14px]" disabled={going} onClick={() => void go()}>{going ? 'Preparing' : 'Analyse this song'}</Button><Button variant="quiet" className="h-10" onClick={onBack}>Choose another</Button></div>
    </section>
  )
}
function nativeDevice(choice: 'auto' | 'processor' | 'graphics', pc: Computer | null) {
  const v = pc?.verdict
  if (!pc || !v) return '…'
  const processor = `Processor, ${pc.cores} ${pc.cores > 1 ? 'cores' : 'core'}`
  if (choice === 'processor' || v.problem) return processor
  if (choice === 'graphics') return 'Graphics card'
  if (v.processor && v.graphics) return v.graphics < v.processor ? 'Graphics card' : processor
  return 'Whichever is faster, checked the first time'
}
function Clock() {
  const ref = useRef<HTMLSpanElement>(null)
  useFrame(() => { if (ref.current) { const t = time(player.position); if (ref.current.textContent !== t) ref.current.textContent = t } })
  return <span ref={ref} className="num w-10 text-right text-dim" />
}

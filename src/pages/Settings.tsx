import { useCallback, useEffect, useState } from 'react'
import { MODELS, type ModelSpec } from '../engine/models/registry'
import { scaleOf } from '../engine/theory/solfege'
import { PRESETS } from '../audio/synth'
import { STEMS } from '../engine/types'
import { capabilities, type Capabilities } from '../state/capabilities'
import { storageUse } from '../state/db'
import { DEFAULT_SETTINGS, useSettings } from '../state/settings'
import { compareDevices, computer, desktop, downloadModel, removeModel as removeNative, reveal, type Computer } from '../platform/desktop'
import { fetchModel, isCached, removeModel } from '../workers/modelCache'
import { Bar, Button, Check, Notice, Segmented, Select } from '../ui/controls'
import { Shell } from '../ui/Shell'
import { STEM_NAME, bytes } from '../ui/theme'

export default function Settings() {
  const s = useSettings()
  const sol = (p: Partial<typeof s.solfege>) => s.set({ solfege: { ...s.solfege, ...p } })
  const [cap, setCap] = useState<Capabilities | null>(null)
  const [use, setUse] = useState<{ usage: number; quota: number; folder?: string } | null>(null)
  const refresh = useCallback(() => { void storageUse().then(setUse) }, [])
  useEffect(() => { void capabilities().then(setCap); refresh() }, [refresh])
  const scale = (tonic: number, mode: 'major' | 'minor') => scaleOf({ tonic, mode }, s.solfege).map((x) => x.solfege).join(' ')
  return (
    <Shell>
      <div className="mx-auto max-w-[760px]">
        <h1 className="mt-8 mb-2 text-[26px] font-bold">Settings</h1>
        <Group title="Do Re Mi">
          <Item label="System" hint={s.solfege.system === 'movable' ? 'Do is the home note of the key.' : 'Do is always C.'}><Segmented label="System" value={s.solfege.system} onChange={(system) => sol({ system })} options={[{ value: 'movable', label: 'Movable Do' }, { value: 'fixed', label: 'Fixed Do' }]} /></Item>
          {s.solfege.system === 'movable' && <Item label="Minor keys" hint={s.solfege.minor === 'do' ? 'The home note is Do, with Me, Le and Te.' : 'The home note is La, sharing Do with the relative major.'}><Segmented label="Minor keys" value={s.solfege.minor} onChange={(minor) => sol({ minor })} options={[{ value: 'do', label: 'Start on Do' }, { value: 'la', label: 'Start on La' }]} /></Item>}
          <Item label="Notes outside the scale" hint="Automatic uses Di, Ri, Fi, Si, Li when the line rises and Ra, Me, Se, Le, Te when it falls."><Select label="Notes outside the scale" className="w-52" value={s.solfege.chromatic} onChange={(chromatic) => sol({ chromatic })} options={[{ value: 'auto', label: 'Automatic' }, { value: 'raised', label: 'Always raised' }, { value: 'lowered', label: 'Always lowered' }, { value: 'accidentals', label: 'Sharps and flats (Do♯)' }]} /></Item>
          <p className="text-dim">D major reads <b className="text-text">{scale(2, 'major')}</b>. D minor reads <b className="text-text">{scale(2, 'minor')}</b>.</p>
          <Check label="Follow key changes within a song" checked={s.followModulation} onChange={(followModulation) => s.set({ followModulation })} />
        </Group>
        <Group title="Sounds for detected notes">
          {STEMS.filter((x) => x !== 'drums').map((x) => <Item key={x} label={STEM_NAME[x]}><Select label={STEM_NAME[x]} className="w-52" value={s.presets[x]} onChange={(v) => s.set({ presets: { ...s.presets, [x]: v } })} options={PRESETS.map((p) => ({ value: p.id, label: p.name }))} /></Item>)}
        </Group>
        <Group title="Analysis">
          <Item label="How readily to report notes" hint="Fewer mistakes, or fewer gaps. Applies to the next analysis."><Segmented label="Sensitivity" value={s.sensitivity} onChange={(sensitivity) => s.set({ sensitivity })} options={[{ value: 'strict', label: 'Only clear' }, { value: 'balanced', label: 'Balanced' }, { value: 'sensitive', label: 'Quiet too' }]} /></Item>
          {desktop ? <NativeDevice /> : <Item label="Separate instruments on" hint={cap ? (cap.webgpu.ok ? `Graphics card available: ${cap.webgpu.name || 'WebGPU'}. Faster, but new. Results are checked, and the processor takes over if they are wrong.` : 'No usable graphics card was found in this browser, so the processor is used.') : ''}><Segmented label="Processor" value={s.backend === 'webgpu' ? 'webgpu' : 'wasm'} onChange={(backend) => s.set({ backend })} options={[{ value: 'wasm', label: 'Processor' }, { value: 'webgpu', label: 'Graphics card' }]} /></Item>}
          {cap && !desktop && <p className="num text-dim">{cap.threads} processor threads{cap.isolated ? '' : ' (only one usable, because the page is not cross-origin isolated)'}{cap.memoryGB ? `, ${cap.memoryGB >= 8 ? 'at least 8' : cap.memoryGB} GB of memory reported` : ''}.</p>}
        </Group>
        <Group title="Models on this device">
          <p className="text-dim">{desktop ? 'The separation model is downloaded when first needed. The others come with the app.' : 'Models are downloaded when first needed and kept in this browser.'}</p>
          <ul>{(desktop ? [NATIVE] : Object.values(MODELS)).map((m) => <Model key={m.id} m={m} onChange={refresh} />)}</ul>
          {use?.folder && <p className="num flex flex-wrap items-center gap-3 text-dim"><span>Your songs take {bytes(use.usage)} in {use.folder}.</span><Button onClick={() => void reveal()}>Show the folder</Button></p>}
          {use && !use.folder && <p className="num text-dim">{bytes(use.usage)} stored by this site, out of {bytes(use.quota)} the browser allows.</p>}
        </Group>
        <div className="border-t border-line py-6"><Button onClick={() => s.set(DEFAULT_SETTINGS)}>Restore default settings</Button></div>
      </div>
    </Shell>
  )
}
const Group = ({ title, children }: { title: string; children: React.ReactNode }) => <section className="grid gap-4 border-t border-line py-6 first-of-type:border-0"><h2 className="text-[17px] font-bold">{title}</h2>{children}</section>
const Item = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2"><div className="min-w-0 sm:max-w-[24rem]"><div className="font-medium">{label}</div>{hint && <div className="text-dim">{hint}</div>}</div>{children}</div>

const NATIVE: ModelSpec = { ...MODELS.demucsGpu, name: MODELS.demucs.name, purpose: MODELS.demucs.purpose, note: 'Runs on the graphics card or the processor.' }
const have1 = (m: ModelSpec) => (desktop ? computer().then((c) => c.model) : isCached(m))

/** The desktop app times the processor against the graphics card instead of guessing. */
function NativeDevice() {
  const device = useSettings((s) => s.device), set = useSettings((s) => s.set)
  const [pc, setPc] = useState<Computer | null>(null), [busy, setBusy] = useState(''), [error, setError] = useState('')
  useEffect(() => { void computer().then(setPc) }, [])
  const v = pc?.verdict, s = (x: number) => `${x.toFixed(1)} s`
  const compare = async () => {
    setBusy('Comparing'); setError('')
    try { await compareDevices((e) => setBusy(e.type === 'download' ? `Downloading ${Math.round((e.loaded / e.total) * 100)}%` : 'Comparing')).done; setPc(await computer()) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setBusy('')
  }
  return (
    <>
      <Item label="Split songs on" hint="Automatic uses whichever is faster on this computer. If the graphics card fails, the processor takes over."><Segmented label="Split songs on" value={device} onChange={(d) => set({ device: d })} options={[{ value: 'auto', label: 'Automatic' }, { value: 'processor', label: 'Processor' }, { value: 'graphics', label: 'Graphics card' }]} /></Item>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="num max-w-[26rem] text-dim">{!pc || !v ? '…' : v.problem ? `Your graphics card is not used: ${v.problem}.` : v.processor && v.graphics ? `For 8 seconds of music the processor needs ${s(v.processor)} and the graphics card ${s(v.graphics)}.` : 'Not compared yet. This happens by itself before the first split.'}</p>
        <Button disabled={!!busy} onClick={() => void compare()}>{busy || (v?.problem || v?.processor ? 'Compare again' : 'Compare now')}</Button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </>
  )
}

function Model({ m, onChange }: { m: ModelSpec; onChange: () => void }) {
  const [have, setHave] = useState<boolean | null>(null), [prog, setProg] = useState<number | null>(null), [error, setError] = useState('')
  useEffect(() => { void have1(m).then(setHave) }, [m])
  const get = async () => {
    setError(''); setProg(0)
    try { if (desktop) await downloadModel((e) => { if (e.type === 'download') setProg(e.loaded / e.total) }).done; else await fetchModel(m, (n, t) => setProg(n / t)); setHave(await have1(m)) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setProg(null); onChange()
  }
  return (
    <li className="border-t border-line py-3 first:border-0">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0"><div className="font-medium">{m.name} <span className="num font-normal text-dim">{bytes(m.bytes)}</span></div><div className="text-dim">{m.purpose}. {m.note} <a href={m.source} target="_blank" rel="noreferrer" className="underline decoration-line underline-offset-2 hover:text-text">{m.license} licence</a></div></div>
        {have ? <Button onClick={() => void (desktop ? removeNative() : removeModel(m)).then(() => { setHave(false); onChange() })}>Remove</Button> : <Button disabled={prog !== null || have === null} onClick={() => void get()}>{prog !== null ? `${Math.round(prog * 100)}%` : 'Download'}</Button>}
      </div>
      {prog !== null && <div className="mt-2"><Bar value={prog} label={`Downloading ${m.name}`} /></div>}
      {error && <div className="mt-2"><Notice tone="bad">{error}</Notice></div>}
    </li>
  )
}

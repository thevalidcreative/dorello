import type * as ToneNS from 'tone'
import type { DrumClass, DrumHit, Note } from '../engine/types'
import { player } from './player'

/** Reconstructed notes: sampled instruments through Tone.js, scheduled against the transport clock. */
export type Preset = 'piano' | 'epiano' | 'bass' | 'guitar' | 'strings' | 'synth'
export const PRESETS: { id: Preset; name: string }[] = [
  { id: 'piano', name: 'Piano' }, { id: 'epiano', name: 'Electric piano' }, { id: 'bass', name: 'Bass' },
  { id: 'guitar', name: 'Guitar' }, { id: 'strings', name: 'Strings' }, { id: 'synth', name: 'Synth' },
]
const RANGE: Record<Exclude<Preset, 'synth'>, [number, number, number]> = { piano: [24, 106, 5], epiano: [28, 100, 6], bass: [24, 68, 4], guitar: [40, 92, 5], strings: [36, 97, 6] }
type Voice = ToneNS.Sampler | ToneNS.PolySynth

let tone: Promise<typeof ToneNS> | null = null
const voices = new Map<Preset, Promise<Voice>>()
let drums: Promise<ToneNS.Players> | null = null

async function T() {
  const ctx = await player.ensure()
  tone ??= import('tone').then((t) => { t.setContext(new t.Context({ context: ctx, lookAhead: 0 })); t.getDestination().disconnect(); t.getDestination().connect(player.output!); return t })
  return tone
}
async function voice(p: Preset): Promise<Voice> {
  const t = await T()
  let v = voices.get(p)
  if (!v) {
    v = p === 'synth'
      ? Promise.resolve(new t.PolySynth({ maxPolyphony: 48, voice: t.Synth, options: { oscillator: { type: 'fatsawtooth', count: 2, spread: 12 }, envelope: { attack: 0.008, decay: 0.2, sustain: 0.45, release: 0.15 }, volume: -16 } }).connect(new t.Filter(3200, 'lowpass').toDestination()))
      : new Promise<Voice>((ok, fail) => {
          const [a, b, s] = RANGE[p]
          const urls: Record<number, string> = {}
          for (let n = a; n < b; n += s) urls[n] = `${n}.mp3`
          const sampler: ToneNS.Sampler = new t.Sampler({ urls, baseUrl: `${import.meta.env.BASE_URL}samples/${p}/`, release: 0.25, onload: () => ok(sampler), onerror: (e) => { voices.delete(p); fail(e) } }).toDestination()
        })
    voices.set(p, v)
  }
  return v
}
async function drumKit() {
  const t = await T()
  drums ??= new Promise<ToneNS.Players>((ok, fail) => {
    const names = ['kick', 'snare', 'hihat', 'openhat', 'tom', 'cymbal', 'other']
    const p: ToneNS.Players = new t.Players({ urls: Object.fromEntries(names.map((n) => [n, `${n}.mp3`])), baseUrl: `${import.meta.env.BASE_URL}samples/drums/`, onload: () => ok(p), onerror: (e) => { drums = null; fail(e) } }).toDestination()
  })
  return drums
}
const hz = (n: Pick<Note, 'midi'>) => 440 * 2 ** ((n.midi - 69) / 12)

export async function audition(notes: Pick<Note, 'midi' | 'start' | 'end' | 'velocity'>[], preset: Preset, opts: { maxDuration?: number; together?: boolean } = {}) {
  if (!notes.length) return
  const v = await voice(preset)
  const now = player.ctx!.currentTime + 0.03
  const t0 = Math.min(...notes.map((n) => n.start))
  for (const n of notes) v.triggerAttackRelease(hz(n), Math.max(0.12, Math.min(opts.maxDuration ?? 8, n.end - n.start)), now + (opts.together ? 0 : n.start - t0), n.velocity / 127)
}
export async function auditionDrum(cls: DrumClass, velocity = 100) {
  const k = await drumKit()
  const p = k.player(cls)
  p.volume.value = -20 * (1 - velocity / 127)
  p.start(player.ctx!.currentTime + 0.01)
}

export interface Part { preset: Preset; gain: number; notes: Note[] }
interface Source { parts(): Part[]; hits(): { gain: number; hits: DrumHit[] } | null; clicks(): { time: number; accent: boolean }[] | null }

/** Look-ahead scheduler. Reads the live note list, so edits are heard on the next pass. */
class NoteScheduler {
  private src: Source | null = null
  private timer = 0
  private until = 0
  private base = 0
  private lastPos = 0
  private ready = new Map<Preset, Voice>()
  private kit: ToneNS.Players | null = null
  private click: ToneNS.Synth | null = null
  constructor() { player.onJump(() => this.restart()) }
  attach(s: Source | null) { this.src = s; this.restart() }
  /** Begin loading whatever the enabled parts need. */
  prepare() {
    if (!this.src || !player.playing) return
    for (const p of this.src.parts()) if (!this.ready.has(p.preset)) void voice(p.preset).then((v) => this.ready.set(p.preset, v)).catch(() => {})
    if (this.src.hits() && !this.kit) void drumKit().then((k) => { this.kit = k }).catch(() => {})
    if (this.src.clicks() && !this.click) void T().then((t) => { this.click ??= new t.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.02 }, volume: -8 }).toDestination() })
  }
  private restart() {
    clearInterval(this.timer)
    for (const v of this.ready.values()) v.releaseAll()
    this.kit?.stopAll()
    this.lastPos = this.until = player.position
    this.base = 0
    if (!player.playing || !this.src) return
    this.prepare()
    this.timer = window.setInterval(() => this.tick(), 25)
    this.tick()
  }
  private tick() {
    if (!player.playing || !this.src || !player.ctx) return
    this.prepare()
    const { loop, rate, position: pos } = player
    const len = loop ? loop.end - loop.start : 0
    // Work in unwrapped time: every pass through the loop adds its length.
    if (loop && pos < this.lastPos - len / 2) this.base += len
    this.lastPos = pos
    const here = pos + this.base, to = here + 0.12 * rate
    // After a stall (background tab), skip what is already past instead of playing it in a burst.
    let a = Math.max(this.until, here - 0.03)
    while (a < to - 1e-6) {
      let x = a - this.base
      if (loop && pos < loop.end) while (x >= loop.end - 1e-6) x -= len
      const span = loop && x < loop.end && pos < loop.end ? Math.min(to - a, loop.end - x) : to - a
      this.window(x, x + span, here - a + x, rate)
      a += span
    }
    this.until = Math.max(this.until, to)
  }
  private window(a: number, b: number, pos: number, rate: number) {
    const now = player.ctx!.currentTime
    const at = (t: number) => Math.max(now + 0.002, now + (t - pos) / rate)
    for (const p of this.src!.parts()) {
      const v = this.ready.get(p.preset)
      if (!v || p.gain < 0.001) continue
      for (const n of p.notes) {
        if (n.start < a) continue
        if (n.start >= b) break
        v.triggerAttackRelease(hz(n), Math.max(0.05, (n.end - n.start) / rate), at(n.start), (n.velocity / 127) * Math.min(1, p.gain))
      }
    }
    const h = this.src!.hits()
    if (h && this.kit) for (const d of h.hits) {
      if (d.time < a) continue
      if (d.time >= b) break
      const pl = this.kit.player(d.cls === 'hihat' && d.gm === 46 ? 'openhat' : d.cls)
      pl.volume.setValueAtTime(20 * Math.log10(Math.max(0.01, (d.velocity / 127) * h.gain)), at(d.time))
      pl.start(at(d.time))
    }
    const c = this.src!.clicks()
    if (c && this.click) for (const k of c) if (k.time >= a && k.time < b) this.click.triggerAttackRelease(k.accent ? 1760 : 1175, 0.03, at(k.time))
  }
}
export const scheduler = new NoteScheduler()

import workletUrl from './player.worklet.ts?worker&url'
import type { PcmStereo } from '../engine/separation/demucs'
import { RATE } from './decode'

export interface Loop { start: number; end: number }
type Listener = () => void

/** Main-thread face of the transport. Position is extrapolated from the audio clock between reports. */
class Player {
  ctx: AudioContext | null = null
  output: GainNode | null = null
  private node: AudioWorkletNode | null = null
  private starting: Promise<void> | null = null
  private last = { pos: 0, time: 0 }
  private pending: { tracks: Map<string, PcmStereo>; length: number } | null = null
  private levels: Record<string, number> = {}
  playing = false
  rate = 1
  loop: Loop | null = null
  duration = 0
  peaks: Record<string, number> = {}
  private subs = new Set<Listener>()
  private jumps = new Set<Listener>()

  subscribe(f: Listener) { this.subs.add(f); return () => { this.subs.delete(f) } }
  /** Called whenever time stops being continuous: seek, loop change, pause, speed. */
  onJump(f: Listener) { this.jumps.add(f); return () => { this.jumps.delete(f) } }
  private emit() { this.subs.forEach((f) => f()) }
  private jump() { this.jumps.forEach((f) => f()) }

  async ensure(): Promise<AudioContext> {
    // Safari only lets sound start inside the tap itself, so the context is made and resumed before any waiting.
    if (!this.ctx) {
      // Without this an iPhone's silent switch mutes the page.
      const s = (navigator as { audioSession?: { type: string } }).audioSession
      if (s) s.type = 'playback'
      this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' })
    }
    const ctx = this.ctx
    const resumed = ctx.state === 'running' ? null : ctx.resume()
    this.starting ??= (async () => {
      await ctx.audioWorklet.addModule(workletUrl)
      this.output = ctx.createGain()
      this.output.connect(ctx.destination)
      this.node = new AudioWorkletNode(ctx, 'dorello-transport', { numberOfInputs: 0, outputChannelCount: [2] })
      this.node.connect(this.output)
      this.node.port.onmessage = (e) => {
        const m = e.data
        if (m.type === 'pos') { this.last = { pos: m.pos / RATE, time: m.time }; this.peaks = m.peaks }
        if (m.type === 'ended') { this.playing = false; this.last = { pos: 0, time: 0 }; this.jump(); this.emit() }
      }
      if (this.pending) this.post(this.pending)
      this.node.port.postMessage({ type: 'rate', rate: this.rate })
      this.sendLoop()
      this.node.port.postMessage({ type: 'seek', pos: this.last.pos * RATE })
    })().catch((e) => { this.starting = null; throw e })
    await this.starting
    await resumed
    return ctx
  }
  private post(p: { tracks: Map<string, PcmStereo>; length: number }) {
    this.node?.port.postMessage({ type: 'load', length: p.length, tracks: [...p.tracks].map(([id, t]) => ({ id, l: t.l, r: t.r, gain: t.gain, level: this.levels[id] ?? 0 })) })
  }
  load(tracks: Map<string, PcmStereo>, duration: number) {
    this.duration = duration
    this.pending = { tracks, length: Math.round(duration * RATE) }
    this.post(this.pending)
  }
  unload() {
    this.pause(); this.loop = null; this.sendLoop(); this.last = { pos: 0, time: 0 }
    this.load(new Map(), 0); this.rate = 1; this.node?.port.postMessage({ type: 'rate', rate: 1 }); this.emit()
  }
  setLevels(levels: Record<string, number>) { this.levels = levels; this.node?.port.postMessage({ type: 'levels', levels }) }
  /** Time currently leaving the speakers, in song seconds. */
  get position(): number {
    if (!this.playing || !this.ctx) return this.last.pos
    let p = this.last.pos + Math.max(0, Math.min(0.25, this.ctx.currentTime - this.last.time)) * this.rate
    if (this.loop && this.last.pos < this.loop.end && p >= this.loop.end) p -= this.loop.end - this.loop.start
    return Math.min(p, this.duration)
  }
  async play(from?: number) {
    await this.ensure()
    if (from !== undefined) this.seek(from)
    this.last = { pos: this.last.pos, time: this.ctx!.currentTime }
    this.playing = true
    this.node!.port.postMessage({ type: 'play' })
    this.jump(); this.emit()
  }
  pause() {
    if (!this.playing) return
    const p = this.position
    this.playing = false
    this.last = { pos: p, time: 0 }
    this.node?.port.postMessage({ type: 'pause' })
    this.jump(); this.emit()
  }
  toggle() { if (this.playing) this.pause(); else void this.play() }
  seek(t: number) {
    const pos = Math.max(0, Math.min(this.duration, t))
    this.last = { pos, time: this.ctx?.currentTime ?? 0 }
    this.node?.port.postMessage({ type: 'seek', pos: pos * RATE })
    this.jump(); this.emit()
  }
  setRate(rate: number) {
    this.last = { pos: this.position, time: this.ctx?.currentTime ?? 0 }
    this.rate = rate
    this.node?.port.postMessage({ type: 'rate', rate })
    this.jump(); this.emit()
  }
  setLoop(loop: Loop | null) {
    this.loop = loop && loop.end - loop.start > 0.05 ? loop : null
    this.sendLoop()
    this.jump(); this.emit()
  }
  private sendLoop() { this.node?.port.postMessage({ type: 'loop', loop: this.loop && { a: Math.round(this.loop.start * RATE), b: Math.round(this.loop.end * RATE) } }) }
}
export const player = new Player()

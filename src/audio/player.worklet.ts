/**
 * Multitrack transport. Every stem is read from one position in one place, so stems cannot drift apart.
 * Speed changes use WSOLA on the summed output, which keeps pitch and stays loop-accurate.
 */
declare const sampleRate: number
declare const currentTime: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor { readonly port: MessagePort }

interface Page { l: Int16Array; r: Int16Array }
interface Track { id: string; l: Int16Array; r: Int16Array; k: number; g: number; target: number; peak: number }
const HOP = 1024, FRAME = 2048, SEARCH = 440
/** Without shared memory the song arrives in pages of 1.5 seconds, a few around the position at a time. */
const BITS = 16, AHEAD = 5

class Transport extends AudioWorkletProcessor {
  private tracks: Track[] = []
  private length = 0
  private pos = 0
  private rate = 1
  private playing = false
  private loop: { a: number; b: number } | null = null
  private outL = new Float32Array(HOP)
  private outR = new Float32Array(HOP)
  private avail = 0
  private read = 0
  private tailL = new Float32Array(HOP)
  private tailR = new Float32Array(HOP)
  private natural = -1
  private win = Float32Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME))
  private bufL = new Float32Array(FRAME + 2 * SEARCH)
  private bufR = new Float32Array(FRAME + 2 * SEARCH)
  private refL = new Float32Array(HOP)
  private refR = new Float32Array(HOP)
  private blockL = new Float32Array(128)
  private blockR = new Float32Array(128)
  private xfade = 0
  private xpos = 0
  private fade = 0
  private ticks = 0
  /** Null when the tracks are in shared memory. Otherwise, one entry per track for each page that is here. */
  private pages: Map<number, Page[]> | null = null
  private asked = new Set<number>()
  private song = 0

  constructor() {
    super()
    this.port.onmessage = (e) => {
      const m = e.data
      if (m.type === 'load') {
        this.tracks = m.tracks.map((t: { id: string; l: Int16Array; r: Int16Array; gain: number; level: number }) => ({ id: t.id, l: t.l, r: t.r, k: t.gain / 32767, g: t.level, target: t.level, peak: 0 }))
        this.length = m.length
        this.song = m.song
        this.pages = m.paged ? new Map() : null
        this.asked.clear()
        this.reset(Math.min(this.pos, this.length))
      } else if (m.type === 'page') { if (m.song === this.song && this.pages) { this.pages.set(m.index, m.data); this.asked.delete(m.index) } }
      else if (m.type === 'levels') for (const t of this.tracks) t.target = m.levels[t.id] ?? 0
      else if (m.type === 'play') { this.playing = true; this.fade = 0 }
      else if (m.type === 'pause') { this.playing = false; this.report() }
      else if (m.type === 'seek') { this.reset(Math.max(0, Math.min(this.length, m.pos))); this.fade = 0; this.report() }
      else if (m.type === 'rate') { const p = this.now(); this.rate = m.rate; this.reset(p) }
      else if (m.type === 'loop') this.loop = m.loop && m.loop.b - m.loop.a > 256 ? m.loop : null
      if (m.type !== 'page') this.want()
    }
  }
  /** Ask for the pages that will be heard soon and drop the others. */
  private want() {
    const have = this.pages
    if (!have || !this.length) return
    const last = (this.length - 1) >> BITS, need = new Set<number>()
    const add = (from: number, count: number) => { for (let p = Math.max(0, from >> BITS), end = Math.min(last, (from >> BITS) + count); p <= end; p++) need.add(p) }
    add(Math.round(this.pos) - FRAME, AHEAD)
    if (this.loop) { add(this.loop.a - FRAME, 2); add(this.loop.b, 1) }
    for (const p of have.keys()) if (!need.has(p)) have.delete(p)
    const ask = [...need].filter((p) => !have.has(p) && !this.asked.has(p))
    if (!ask.length) return
    for (const p of ask) this.asked.add(p)
    this.port.postMessage({ type: 'need', song: this.song, pages: ask })
  }
  private ready() {
    if (!this.pages) return true
    const at = Math.round(this.pos), from = Math.max(0, at - SEARCH) >> BITS, to = Math.min(this.length - 1, at + FRAME + SEARCH) >> BITS
    for (let p = from; p <= to; p++) if (!this.pages.has(p)) return false
    return true
  }
  private reset(p: number) { this.pos = p; this.avail = 0; this.read = 0; this.natural = -1; this.tailL.fill(0); this.tailR.fill(0); this.xfade = 0 }
  /** Source position of the sample about to be heard. */
  private now() {
    let p = this.rate === 1 ? this.pos : this.pos - this.avail * this.rate
    if (this.loop && p < this.loop.a && this.pos >= this.loop.a && this.rate !== 1) p += this.loop.b - this.loop.a
    return Math.max(0, p)
  }
  private report() {
    const peaks: Record<string, number> = {}
    for (const t of this.tracks) { peaks[t.id] = t.peak; t.peak = 0 }
    this.port.postMessage({ type: 'pos', pos: this.now(), time: currentTime, playing: this.playing, peaks })
  }
  /** Mix n samples from a source position. Gains move smoothly so mute and solo never click. */
  private mix(at: number, n: number, L: Float32Array, R: Float32Array, ramp: boolean) {
    L.fill(0, 0, n); R.fill(0, 0, n)
    const s = Math.round(at)
    for (let k = 0; k < this.tracks.length; k++) {
      const t = this.tracks[k]
      const g0 = t.g, g1 = ramp ? g0 + (t.target - g0) * Math.min(1, n / 900) : g0
      if (ramp) t.g = Math.abs(t.target - g1) < 1e-4 ? t.target : g1
      if (g0 < 1e-5 && g1 < 1e-5) continue
      const dg = (g1 - g0) / n, len = this.pages ? this.length : t.l.length
      let pk = t.peak
      const stop = Math.min(n, len - s)
      for (let i = Math.max(0, -s); i < stop;) {
        // The whole track, or the part of it on this page.
        const page = (s + i) >> BITS, src = this.pages ? this.pages.get(page)?.[k] : t
        const from = this.pages ? page << BITS : 0, end = this.pages ? Math.min(stop, from + (1 << BITS) - s) : stop
        if (src) for (; i < end; i++) {
          const j = s + i - from, g = (g0 + dg * i) * t.k
          const a = src.l[j] * g, b = src.r[j] * g
          L[i] += a; R[i] += b
          const m = a < 0 ? -a : a
          if (m > pk) pk = m
        }
        i = end
      }
      t.peak = pk
    }
  }
  private stretch() {
    const base = Math.round(this.pos) - SEARCH
    this.mix(base, FRAME + 2 * SEARCH, this.bufL, this.bufR, true)
    let off = SEARCH
    if (this.natural >= 0) {
      // Align with what would have followed the previous frame.
      this.mix(this.natural, HOP, this.refL, this.refR, false)
      let best = -Infinity
      const score = (o: number, step: number) => {
        let c = 0, e = 1e-9
        for (let i = 0; i < HOP; i += step) { const x = this.bufL[o + i] + this.bufR[o + i]; c += x * (this.refL[i] + this.refR[i]); e += x * x }
        return c / Math.sqrt(e)
      }
      for (let o = 0; o <= 2 * SEARCH; o += 6) { const s = score(o, 6); if (s > best) { best = s; off = o } }
      best = -Infinity
      const c = off
      for (let o = Math.max(0, c - 5); o <= Math.min(2 * SEARCH, c + 5); o++) { const s = score(o, 3); if (s > best) { best = s; off = o } }
    }
    for (let i = 0; i < HOP; i++) {
      this.outL[i] = this.tailL[i] + this.bufL[off + i] * this.win[i]
      this.outR[i] = this.tailR[i] + this.bufR[off + i] * this.win[i]
      this.tailL[i] = this.bufL[off + HOP + i] * this.win[HOP + i]
      this.tailR[i] = this.bufR[off + HOP + i] * this.win[HOP + i]
    }
    this.natural = base + off + HOP
    this.pos += HOP * this.rate
    if (this.loop && this.pos >= this.loop.b) this.pos = this.loop.a + (this.pos - this.loop.b)
    this.avail = HOP
    this.read = 0
  }
  process(_: Float32Array[][], outputs: Float32Array[][]) {
    const L = outputs[0][0], R = outputs[0][1] ?? outputs[0][0]
    const n = L.length
    if (this.playing && this.length && !this.ready()) this.fade = 0
    else if (this.playing && this.length) {
      if (this.rate === 1) {
        this.mix(this.pos, n, L, R, true)
        if (this.xfade > 0) {
          this.mix(this.xpos, n, this.blockL, this.blockR, false)
          for (let i = 0; i < n; i++) { const w = Math.max(0, this.xfade - i) / 512; L[i] = L[i] * (1 - w) + this.blockL[i] * w; R[i] = R[i] * (1 - w) + this.blockR[i] * w }
          this.xpos += n; this.xfade = Math.max(0, this.xfade - n)
        }
        this.pos += n
        if (this.loop && this.pos >= this.loop.b) { this.xpos = this.pos; this.xfade = 512; this.pos = this.loop.a + (this.pos - this.loop.b) }
      } else for (let i = 0; i < n; i++) {
        if (!this.avail) this.stretch()
        L[i] = this.outL[this.read]; R[i] = this.outR[this.read]
        this.read++; this.avail--
      }
      // Short fade-in after play or seek.
      if (this.fade < 256) for (let i = 0; i < n; i++) { const g = Math.min(1, (this.fade + i) / 256); L[i] *= g; R[i] *= g }
      this.fade += n
      if (this.now() >= this.length) { this.playing = false; this.reset(0); this.port.postMessage({ type: 'ended' }); this.report() }
    }
    if (++this.ticks % 8 === 0) { this.want(); if (this.playing) this.report() }
    return true
  }
}
registerProcessor('dorello-transport', Transport)
void sampleRate
export {}

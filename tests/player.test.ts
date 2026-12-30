import { beforeAll, expect, it } from 'vitest'

interface Port { onmessage: (e: { data: unknown }) => void; postMessage: (m: { type: string; pages: number[]; song: number }) => void }
interface Processor { port: Port; process: (i: never[], o: Float32Array[][]) => boolean }
let make: new () => Processor
beforeAll(async () => {
  Object.assign(globalThis, { sampleRate: 44100, currentTime: 0, AudioWorkletProcessor: class { port = { onmessage: null, postMessage: () => {} } }, registerProcessor: (_: string, c: typeof make) => { make = c } })
  await import('../src/audio/player.worklet')
})

const LENGTH = 44100 * 14, PAGE = 1 << 16
const noise = (seed: number) => Int16Array.from({ length: LENGTH }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return seed >> 17 })

/** Plays the same session from memory and in pages. Pages arrive `delay` blocks after they were asked for. */
function session(paged: boolean, delay: number, tracks: { l: Int16Array; r: Int16Array }[], steps: [number, object][], blocks: number) {
  const p = new make(), out: number[] = [], due: { at: number; index: number; song: number }[] = []
  let now = 0, asked = 0, held = 0, most = 0
  p.port.postMessage = (m) => { if (m.type === 'need') for (const index of m.pages) { asked++; due.push({ at: now + delay, index, song: m.song }) } }
  const tell = (data: object) => p.port.onmessage({ data })
  tell({ type: 'load', paged, song: 1, length: LENGTH, tracks: tracks.map((t, i) => ({ id: `${i}`, l: paged ? new Int16Array(0) : t.l, r: paged ? new Int16Array(0) : t.r, gain: 1, level: 1 })) })
  for (; now < blocks; now++) {
    for (const [at, m] of steps) if (at === now) tell(m)
    for (const d of due.filter((x) => x.at <= now)) { tell({ type: 'page', song: d.song, index: d.index, data: tracks.map((t) => ({ l: t.l.slice(d.index * PAGE, (d.index + 1) * PAGE), r: t.r.slice(d.index * PAGE, (d.index + 1) * PAGE) })) }); due.splice(due.indexOf(d), 1); held++ }
    most = Math.max(most, (p as unknown as { pages: Map<number, unknown> | null }).pages?.size ?? 0)
    const o = [new Float32Array(128), new Float32Array(128)]
    p.process([], [o])
    out.push(...o[0], ...o[1])
  }
  return { out, asked, held, most }
}

const tracks = [{ l: noise(1), r: noise(2) }, { l: noise(3), r: noise(4) }]
const same = (a: number[], b: number[]) => { let worst = 0; for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i])); return worst }

it.each([1, 0.75, 1.5])('sounds the same in pages as from memory at speed %s', (rate) => {
  const steps: [number, object][] = [[0, { type: 'rate', rate }], [40, { type: 'play' }], [500, { type: 'loop', loop: { a: 44100, b: 130000 } }], [1500, { type: 'loop', loop: null }], [1501, { type: 'pause' }], [1502, { type: 'seek', pos: 500000 }], [1600, { type: 'play' }]]
  const memory = session(false, 0, tracks, steps, 2600), pages = session(true, 20, tracks, steps, 2600)
  expect(memory.asked).toBe(0)
  expect(pages.held).toBeGreaterThan(5)
  expect(Math.max(...memory.out.slice(1700 * 256, 1800 * 256).map(Math.abs))).toBeGreaterThan(0.1)
  expect(same(memory.out, pages.out)).toBe(0)
}, 30_000)

it('waits for a late page instead of skipping music, and keeps only a few', () => {
  const steps: [number, object][] = [[0, { type: 'play' }]]
  const r = session(true, 60, tracks, steps, 3000), memory = session(false, 0, tracks, steps, 3000)
  // Silent until the first pages are here, then the song from its beginning.
  const n = 400 * 256
  expect(Math.max(...r.out.slice(0, 60 * 256).map(Math.abs))).toBe(0)
  expect(same(r.out.slice(60 * 256, 60 * 256 + n), memory.out.slice(0, n))).toBe(0)
  expect(r.most).toBeLessThanOrEqual(7)
}, 30_000)

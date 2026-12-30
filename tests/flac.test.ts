import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readFlac } from '../src/audio/flac'

const load = (f: string) => { const b = readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer }
const has = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
// FLAC_EXTRA adds a folder of other files.
const files = ['e2e/audio', ...(process.env.FLAC_EXTRA ? [process.env.FLAC_EXTRA] : [])].flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.flac')).map((f) => `${d}/${f}`))

describe('FLAC', () => {
  it.runIf(has).each(files)('decodes %s to exactly what FFmpeg does', async (f) => {
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:a', '-f', 's32le', '-'], { maxBuffer: 1e9 })
    const want = new Int32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), got = (await readFlac(load(f)))!
    const n = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=channels', '-of', 'csv=p=0', f]).toString())
    expect(got.channels[0].length).toBe(want.length / n)
    let worst = 0
    got.channels.forEach((c, k) => { for (let i = 0; i < c.length; i++) worst = Math.max(worst, Math.abs(c[i] - Math.fround(want[i * n + k] / 2 ** 31))) })
    expect(worst).toBe(0)
  })
  it('copes with files that are cut short or not FLAC', async () => {
    const whole = load('e2e/audio/flac-16-bit.flac'), full = (await readFlac(whole))!.channels[0].length
    const half = (await readFlac(whole.slice(0, whole.byteLength / 2)))!.channels[0].length
    expect(half).toBeGreaterThan(full * 0.3); expect(half).toBeLessThan(full * 0.7)
    expect(await readFlac(load('e2e/audio/wav.wav'))).toBeNull()
  })
})

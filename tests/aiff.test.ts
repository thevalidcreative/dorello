import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { readAiff } from '../src/audio/aiff'

const load = (f: string) => { const b = readFileSync(`e2e/audio/${f}`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer }

it('reads the same samples as the WAV of the same recording', () => {
  const a = readAiff(load('aiff.aiff'))!, w = new Int16Array(load('wav.wav').slice(-a.channels[0].length * 4))
  expect(a.rate).toBe(44100)
  expect(a.channels.length).toBe(2)
  let worst = 0
  for (let i = 0; i < a.channels[0].length; i++) worst = Math.max(worst, Math.abs(a.channels[0][i] * 32768 - w[i * 2]), Math.abs(a.channels[1][i] * 32768 - w[i * 2 + 1]))
  expect(worst).toBeLessThanOrEqual(2)
})
it('leaves other and damaged files alone', () => {
  expect(readAiff(load('wav.wav'))).toBeNull()
  expect(readAiff(load('aiff.aiff').slice(0, 54))).toBeNull()
  expect(readAiff(new ArrayBuffer(4))).toBeNull()
})

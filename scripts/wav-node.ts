import { readFileSync } from 'node:fs'
/** 16-bit PCM WAV reader for the validation scripts. */
export function readWav(path: string): { sr: number; ch: Float32Array[] } {
  const b = readFileSync(path)
  let o = 12, sr = 0, nc = 0
  for (;;) {
    const id = b.toString('ascii', o, o + 4), len = b.readUInt32LE(o + 4)
    if (id === 'fmt ') { nc = b.readUInt16LE(o + 10); sr = b.readUInt32LE(o + 12) }
    if (id === 'data') {
      const n = Math.floor(Math.min(len, b.length - o - 8) / 2 / nc)
      const ch = Array.from({ length: nc }, () => new Float32Array(n))
      for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) ch[c][i] = b.readInt16LE(o + 8 + (i * nc + c) * 2) / 32768
      return { sr, ch }
    }
    o += 8 + len + (len & 1)
  }
}

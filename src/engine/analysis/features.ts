import Meyda from 'meyda'
import type { DrumHit, Note } from '../types'
import { rms, toDb } from '../dsp/util'
import type { BarFeatures } from './sections'

/** Timbre (Meyda MFCCs), chroma, level and arrangement density per bar. */
export function barFeatures(x: Float32Array, sr: number, downbeats: number[], duration: number, chromaAt: (t: number) => Float32Array | undefined, vocals: (t: number) => number, stems: { id: string }[], notes: Note[], drums: DrumHit[]): BarFeatures[] {
  const d = downbeats.length > 3 ? downbeats : Array.from({ length: Math.floor(duration / 2) }, (_, i) => i * 2)
  const edges = [...d.filter((t) => t < duration - 0.3), duration]
  if (edges[0] > 1) edges.unshift(0)
  Meyda.bufferSize = 2048; Meyda.sampleRate = sr; Meyda.numberOfMFCCCoefficients = 13; Meyda.melBands = 26
  const out: BarFeatures[] = []
  for (let i = 0; i < edges.length - 1; i++) {
    const [start, end] = [edges[i], edges[i + 1]]
    const mfcc = new Array<number>(12).fill(0), chroma = new Array<number>(12).fill(0)
    let c = 0, voc = 0
    const N = 16
    for (let k = 0; k < N; k++) {
      const t = start + ((k + 0.5) / N) * (end - start)
      const s = Math.floor(t * sr) - 1024
      if (s < 0 || s + 2048 > x.length) continue
      const m = Meyda.extract('mfcc', x.slice(s, s + 2048)) as unknown as number[] | null
      if (m && m.every(Number.isFinite)) { for (let j = 0; j < 12; j++) mfcc[j] += m[j + 1]; c++ }
      const ch = chromaAt(t)
      if (ch) for (let j = 0; j < 12; j++) chroma[j] += ch[j]
      voc += vocals(t) / N
    }
    const playing = stems.filter((s) => (s.id === 'drums' ? drums.some((h) => h.time >= start && h.time < end) : notes.some((n) => n.stem === s.id && n.start < end - 0.1 && n.end > start + 0.1))).length
    out.push({ start, end, chroma, timbre: mfcc.map((v) => v / Math.max(1, c)), level: toDb(rms(x, start * sr, end * sr)), vocals: voc, density: stems.length ? playing / stems.length : 0 })
  }
  return out
}

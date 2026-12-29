import { midiToFreq } from '../src/engine/dsp/util'
export interface TNote { midi: number; start: number; end: number; vel?: number }
/** Plucked harmonic tones with known timing, so detectors can be scored exactly. */
export function render(notes: TNote[], dur: number, sr: number, o: { harmonics?: number; decay?: number; noise?: number; bend?: (n: TNote, t: number) => number } = {}): Float32Array {
  const x = new Float32Array(Math.round(dur * sr))
  for (const n of notes) {
    const a = Math.round(n.start * sr), b = Math.min(x.length, Math.round((n.end + 0.05) * sr))
    let ph = 0
    for (let i = a; i < b; i++) {
      const t = (i - a) / sr, left = n.end - n.start - t
      ph += (2 * Math.PI * midiToFreq(n.midi + (o.bend?.(n, t) ?? 0))) / sr
      const env = Math.min(1, t / 0.006) * Math.exp(-t * (o.decay ?? 1.2)) * (left < 0 ? Math.max(0, 1 + left / 0.05) : 1) * (n.vel ?? 0.3)
      let s = 0
      for (let h = 1; h <= (o.harmonics ?? 6); h++) s += Math.sin(ph * h) / h ** 1.3
      x[i] += s * env
    }
  }
  if (o.noise) { let seed = 7; for (let i = 0; i < x.length; i++) { seed = (seed * 16807) % 2147483647; x[i] += (seed / 2147483647 - 0.5) * 2 * o.noise } }
  return x
}
export function clicks(times: number[], dur: number, sr: number): Float32Array {
  const x = new Float32Array(Math.round(dur * sr))
  let seed = 3
  for (const t of times) for (let i = 0; i < sr * 0.05; i++) { seed = (seed * 16807) % 2147483647; const k = Math.round(t * sr) + i; if (k < x.length) x[k] += (seed / 2147483647 - 0.5) * Math.exp(-i / (sr * 0.012)) }
  return x
}

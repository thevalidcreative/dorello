import type { InstrumentGuess } from '../types'
import type { Infer } from '../models/infer'
import { rms } from '../dsp/util'

/** YAMNet (Google, Apache-2.0) as an independent check on what each stem sounds like. */
export const YAMNET_SR = 16000
/** AudioSet class index -> instrument family. Unlisted classes are ignored. */
const FAMILY: Record<number, string> = {
  137: 'Bass guitar', 189: 'Bass guitar',
  138: 'Acoustic guitar', 139: 'Acoustic guitar', 140: 'Acoustic guitar', 141: 'Acoustic guitar',
  136: 'Electric guitar',
  135: 'Guitar',
  142: 'Banjo / mandolin / ukulele', 144: 'Banjo / mandolin / ukulele', 146: 'Banjo / mandolin / ukulele', 143: 'Banjo / mandolin / ukulele', 145: 'Banjo / mandolin / ukulele',
  148: 'Piano',
  149: 'Electric piano',
  147: 'Keyboard', 155: 'Keyboard',
  150: 'Organ', 151: 'Organ', 152: 'Organ',
  153: 'Synthesizer', 154: 'Synthesizer',
  157: 'Drums', 158: 'Drums', 159: 'Drums', 160: 'Drums', 161: 'Drums', 162: 'Drums', 163: 'Drums', 164: 'Drums', 165: 'Drums', 166: 'Drums', 167: 'Drums', 156: 'Drums', 169: 'Drums', 170: 'Drums', 171: 'Drums',
  175: 'Mallets', 176: 'Mallets', 177: 'Mallets', 178: 'Mallets', 174: 'Mallets',
  184: 'Strings', 185: 'Strings', 186: 'Strings', 187: 'Strings', 188: 'Strings', 179: 'Strings',
  180: 'Brass', 181: 'Brass', 182: 'Brass', 183: 'Brass',
  190: 'Woodwind', 191: 'Woodwind', 192: 'Woodwind', 193: 'Woodwind',
  194: 'Harp',
  203: 'Harmonica / accordion', 204: 'Harmonica / accordion',
  // Sung vocals often register as speech. Choir and chant classes also fire on synth pads, so they stay apart.
  0: 'Singing', 24: 'Singing', 29: 'Singing', 30: 'Singing', 31: 'Singing', 25: 'Choir', 27: 'Choir', 28: 'Choir', 249: 'Choir', 250: 'Choir',
}

export async function classifyInstruments(x: Float32Array, model: Infer): Promise<InstrumentGuess[]> {
  // Up to twelve 10-second excerpts spread over the audible part of the stem.
  const len = 10 * YAMNET_SR
  const all = rms(x)
  if (all < 1e-4) return []
  const starts: number[] = []
  for (let s = 0; s < Math.max(1, x.length - len / 2); s += len) if (rms(x, s, s + len) > all * 0.4) starts.push(s)
  const pick = starts.length <= 12 ? starts : Array.from({ length: 12 }, (_, i) => starts[Math.floor((i * starts.length) / 12)])
  const sum = new Map<string, number>()
  let frames = 0
  for (const s of pick) {
    const seg = x.slice(s, Math.min(x.length, s + len))
    if (seg.length < YAMNET_SR) continue
    const g = 0.12 / Math.max(rms(seg), 1e-5)
    for (let i = 0; i < seg.length; i++) seg[i] = Math.max(-1, Math.min(1, seg[i] * g))
    const r = await model.run({ [model.inputs[0]]: { data: seg, dims: [seg.length] } })
    const out = Object.values(r).find((t) => t.dims[t.dims.length - 1] === 521)!
    const F = out.dims[0]
    for (let f = 0; f < F; f++) {
      const best = new Map<string, number>()
      for (const [k, fam] of Object.entries(FAMILY)) best.set(fam, Math.max(best.get(fam) ?? 0, out.data[f * 521 + Number(k)]))
      for (const [fam, v] of best) sum.set(fam, (sum.get(fam) ?? 0) + v)
    }
    frames += F
  }
  return [...sum].map(([label, v]) => ({ label, score: v / Math.max(1, frames) })).filter((g) => g.score > 0.03).sort((a, b) => b.score - a.score).slice(0, 4)
}

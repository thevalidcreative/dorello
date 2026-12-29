import type { KeyCandidate, KeyInfo, KeyRegion, ScaleMatch } from '../types'
import { mod, pearson } from '../dsp/util'

/** Key profiles: Krumhansl–Kessler probe tones, and Temperley's corpus (Kostka–Payne) profile. */
const KK = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
}
const TK = {
  major: [0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4],
  minor: [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.133, 0.33],
}
/** Popular-music minor uses the natural 7th far more than common-practice music does. */
const TK_POP_MINOR = TK.minor.map((v, i) => (i === 10 ? 0.38 : i === 11 ? 0.18 : v))
const rotate = (p: number[], t: number) => p.map((_, i) => p[mod(i - t, 12)])

/** Mean correlation with both profile families, for all 24 keys, sorted best first. */
export function scoreKeys(pc: ArrayLike<number>, tonicHint?: ArrayLike<number>): KeyCandidate[] {
  const out: KeyCandidate[] = []
  let hintMax = 1e-9
  if (tonicHint) for (let i = 0; i < 12; i++) hintMax = Math.max(hintMax, tonicHint[i])
  for (let tonic = 0; tonic < 12; tonic++) for (const mode of ['major', 'minor'] as const) {
    const t = mode === 'major' ? TK.major : TK_POP_MINOR
    let r = (pearson(pc, rotate(KK[mode], tonic)) + pearson(pc, rotate(t, tonic))) / 2
    // Chord roots (and the final chord) help tell a key from its relative.
    if (tonicHint) r += 0.12 * (tonicHint[tonic] / hintMax)
    out.push({ tonic, mode, correlation: r, confidence: 0 })
  }
  out.sort((a, b) => b.correlation - a.correlation)
  // Relative weight of each hypothesis: softmax of the correlations.
  const T = 0.05
  let z = 0
  for (const k of out) z += Math.exp((k.correlation - out[0].correlation) / T)
  for (const k of out) k.confidence = Math.exp((k.correlation - out[0].correlation) / T) / z
  return out
}

/**
 * Local keys over time. `frames[i]` is the pitch-class content of time span i. A Viterbi path with
 * a high switching cost keeps short tonicisations from being reported as modulations.
 */
export function keyRegions(frames: Float32Array[], times: number[], context = 8, switchCost = 4): KeyRegion[] {
  const n = frames.length
  if (!n) return []
  const keys: KeyInfo[] = []
  for (let t = 0; t < 12; t++) for (const mode of ['major', 'minor'] as const) keys.push({ tonic: t, mode })
  const score: number[][] = []
  for (let i = 0; i < n; i++) {
    const acc = new Float32Array(12)
    for (let j = Math.max(0, i - context); j <= Math.min(n - 1, i + context); j++) {
      const w = 1 - Math.abs(j - i) / (context + 1)
      for (let k = 0; k < 12; k++) acc[k] += w * frames[j][k]
    }
    const s = scoreKeys(acc)
    score.push(keys.map((k) => s.find((c) => c.tonic === k.tonic && c.mode === k.mode)!.correlation))
  }
  let v = score[0].slice()
  const back: Int8Array[] = []
  for (let i = 1; i < n; i++) {
    let bi = 0
    for (let k = 1; k < 24; k++) if (v[k] > v[bi]) bi = k
    const b = new Int8Array(24)
    const nv = v.map((x, k) => {
      const jump = v[bi] - switchCost
      b[k] = x >= jump ? k : bi
      return Math.max(x, jump) + score[i][k]
    })
    back.push(b)
    v = nv
  }
  let k = v.indexOf(Math.max(...v))
  const path = new Array<number>(n)
  path[n - 1] = k
  for (let i = n - 1; i > 0; i--) { k = back[i - 1][k]; path[i - 1] = k }
  // A move between a key and its relative keeps the same seven notes; it is not a modulation.
  const sig = (q: number) => (keys[q].mode === 'major' ? keys[q].tonic : (keys[q].tonic + 3) % 12)
  for (let i = 0; i < n;) {
    let j = i
    const votes = new Map<number, number>()
    while (j < n && sig(path[j]) === sig(path[i])) { votes.set(path[j], (votes.get(path[j]) ?? 0) + 1); j++ }
    path.fill([...votes].sort((a, b) => b[1] - a[1])[0][0], i, j)
    i = j
  }
  const out: KeyRegion[] = []
  for (let i = 0, s = 0; i <= n; i++) {
    if (i === n || path[i] !== path[s]) {
      const sum = new Float32Array(12)
      for (let j = s; j < i; j++) for (let c = 0; c < 12; c++) sum[c] += frames[j][c]
      const cand = scoreKeys(sum).find((c) => c.tonic === keys[path[s]].tonic && c.mode === keys[path[s]].mode)!
      out.push({ ...keys[path[s]], start: times[s], end: times[i], confidence: cand.confidence })
      s = i
    }
  }
  return out
}

export const SCALES: { id: string; name: string; steps: number[] }[] = [
  { id: 'major', name: 'Major (Ionian)', steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'natural-minor', name: 'Natural minor (Aeolian)', steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'harmonic-minor', name: 'Harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: 'melodic-minor', name: 'Melodic minor', steps: [0, 2, 3, 5, 7, 9, 11] },
  { id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'phrygian', name: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { id: 'lydian', name: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { id: 'mixolydian', name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { id: 'major-pentatonic', name: 'Major pentatonic', steps: [0, 2, 4, 7, 9] },
  { id: 'minor-pentatonic', name: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { id: 'blues', name: 'Blues', steps: [0, 3, 5, 6, 7, 10] },
]

/** Rank scales on the key's tonic by the note content they explain, minus degrees they predict but the song never uses. */
export function matchScales(pc: ArrayLike<number>, key: KeyInfo): ScaleMatch[] {
  let total = 0
  for (let i = 0; i < 12; i++) total += pc[i]
  if (!total) return []
  return SCALES.map((s) => {
    let cov = 0, missing = 0
    for (const st of s.steps) {
      const v = pc[(key.tonic + st) % 12] / total
      cov += v
      missing += Math.max(0, 0.02 - v) / 0.02
    }
    return { id: s.id, name: s.name, tonic: key.tonic, coverage: cov, score: cov - 0.05 * missing }
  }).sort((a, b) => b.score - a.score)
}

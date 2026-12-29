import type { Chord, Note } from '../types'
import { bisect, clamp } from '../dsp/util'
import { QUALITIES } from '../theory/chords'
import type { Posteriors } from '../transcription/basicPitch'

export interface HarmonyFrames { times: number[]; chroma: Float32Array[]; bass: Float32Array[] }

/**
 * Beat-synchronous chroma from the neural note posteriors, which are far less polluted by overtones
 * than an FFT chroma. Bass chroma comes from the transcribed bass line.
 */
export function beatChroma(posts: Posteriors[], bass: Note[], beats: number[], duration: number): HarmonyFrames {
  const times = [0, ...beats.filter((b) => b > 0.15 && b < duration - 0.05), duration]
  const n = times.length - 1
  const chroma = Array.from({ length: n }, () => new Float32Array(12))
  const low = Array.from({ length: n }, () => new Float32Array(12))
  for (const p of posts) for (let f = 0; f < p.frames; f++) {
    const i = Math.min(n - 1, bisect(times, p.time(f)))
    if (i < 0) continue
    const c = chroma[i]
    for (let k = 0; k < 88; k++) {
      const v = p.note[f * 88 + k]
      if (v > 0.12) c[(k + 9) % 12] += v
    }
  }
  for (const b of bass) for (let i = Math.max(0, bisect(times, b.start)); i < n && times[i] < b.end; i++) {
    const d = Math.min(b.end, times[i + 1]) - Math.max(b.start, times[i])
    // The note on the beat defines the chord's bass more than passing notes do.
    low[i][b.midi % 12] += (d / (times[i + 1] - times[i])) * (Math.abs(b.start - times[i]) < 0.08 ? 1.5 : 1)
  }
  return { times, chroma, bass: low }
}

/** Template matching with a Viterbi path that prefers to change chords on downbeats. */
export function detectChords(h: HarmonyFrames, downbeats: number[]): Chord[] {
  const n = h.chroma.length
  if (!n) return []
  const states: { root: number; q: number }[] = []
  for (let root = 0; root < 12; root++) QUALITIES.forEach((_, q) => states.push({ root, q }))
  const N = states.length
  const isDown = h.times.map((t) => downbeats.some((d) => Math.abs(d - t) < 0.08))
  let level = 0
  for (const c of h.chroma) level += c.reduce((a, b) => a + b, 0) / n
  const emit = h.chroma.map((c0, i) => {
    const c = c0.map(Math.sqrt)
    const total = c0.reduce((a, b) => a + b, 0)
    let norm = 0
    for (const v of c) norm += v * v
    norm = Math.sqrt(norm) || 1
    const b = h.bass[i]
    const bs = b.reduce((a, v) => a + v, 0)
    const s = new Float32Array(N + 1)
    states.forEach((st, k) => {
      const q = QUALITIES[st.q]
      let dot = 0, tn = 0
      q.tones.forEach((t, j) => { const w = j === 0 ? 1 : j === 2 ? 0.9 : j === 1 ? 1 : 0.75; dot += w * c[(st.root + t) % 12]; tn += w * w })
      let v = dot / (norm * Math.sqrt(tn)) - q.penalty
      if (bs > 0.2) {
        v += 0.16 * (b[st.root] / bs)
        let inChord = 0
        for (const t of q.tones) inChord += b[(st.root + t) % 12]
        v += 0.06 * (inChord / bs)
      }
      s[k] = v
    })
    s[N] = total < 0.2 * level ? 1.2 : 0.35
    return s
  })
  const SW = 0.32
  let v = Float64Array.from(emit[0])
  const back: Int16Array[] = []
  for (let i = 1; i < n; i++) {
    let bi = 0
    for (let k = 1; k <= N; k++) if (v[k] > v[bi]) bi = k
    const cost = isDown[i] ? SW * 0.35 : SW
    const nv = new Float64Array(N + 1), b = new Int16Array(N + 1)
    for (let k = 0; k <= N; k++) {
      const j = v[bi] - cost
      b[k] = v[k] >= j ? k : bi
      nv[k] = Math.max(v[k], j) + emit[i][k]
    }
    back.push(b); v = nv
  }
  let k = 0
  for (let j = 1; j <= N; j++) if (v[j] > v[k]) k = j
  const path = new Array<number>(n)
  for (let i = n - 1; i >= 0; i--) { path[i] = k; if (i) k = back[i - 1][k] }
  const out: Chord[] = []
  for (let i = 0, s = 0; i <= n; i++) {
    if (i < n && path[i] === path[s]) continue
    const st = path[s]
    const root = st === N ? -1 : states[st].root
    const low = new Float32Array(12)
    let e = 0
    for (let j = s; j < i; j++) { for (let c = 0; c < 12; c++) low[c] += h.bass[j][c] * (j === s ? 1.5 : 1); e += emit[j][st] - (st < N ? 0 : 0.35) }
    let bass = -1
    if (st < N) {
      const tones = QUALITIES[states[st].q].tones.map((t) => (root + t) % 12)
      let m = 0, tot = 0
      low.forEach((x, c) => { tot += x; if (x > m) { m = x; bass = c } })
      // Report a slash chord only when one chord tone clearly dominates the bass.
      if (m < 0.6 * tot || !tones.includes(bass)) bass = root
    }
    // Confidence: margin over the best chord with another root, relative to the fit itself.
    let margin = 0
    if (st < N) for (let j = s; j < i; j++) {
      let alt = -1
      for (let q = 0; q < N; q++) if (states[q].root !== root && emit[j][q] > alt) alt = emit[j][q]
      margin += (emit[j][st] - alt) / (i - s)
    }
    out.push({ start: h.times[s], end: h.times[i], root, quality: st === N ? 'none' : QUALITIES[states[st].q].id, bass, confidence: st === N ? 1 : clamp((e / (i - s)) * 0.6 + margin * 1.5, 0, 1) })
    s = i
  }
  return out
}

import type { Infer, Progress } from '../models/infer'

/** Spotify Basic Pitch (Apache-2.0): windowed inference and a port of its note decoder. */
export const BP_SR = 22050
const WINDOW = 43844
const HOP = 256
const FRAMES = 172
const OVERLAP = 30
const KEEP = FRAMES - OVERLAP
const STRIDE = WINDOW - OVERLAP * HOP
export const BP_MIDI0 = 21
export const BP_PITCHES = 88

export interface Posteriors {
  frames: number
  /** [frame][88] */
  note: Float32Array
  onset: Float32Array
  time(frame: number): number
}

/** Frame index to seconds. Windows advance by 141.27 frames but keep 142, so the clock is per-window. */
export const bpTime = (f: number) => (Math.floor(f / KEEP) * STRIDE + (f % KEEP) * HOP) / BP_SR

export async function basicPitchPosteriors(x: Float32Array, model: Infer, onProgress?: Progress, batch = 4): Promise<Posteriors> {
  const pad = (OVERLAP / 2) * HOP
  const windows = Math.max(1, Math.ceil((x.length + pad) / STRIDE))
  const total = windows * KEEP
  const note = new Float32Array(total * 88)
  const onset = new Float32Array(total * 88)
  for (let w = 0; w < windows; w += batch) {
    const b = Math.min(batch, windows - w)
    const data = new Float32Array(b * WINDOW)
    for (let k = 0; k < b; k++) {
      const from = (w + k) * STRIDE - pad
      const a = Math.max(0, from), z = Math.min(x.length, from + WINDOW)
      if (z > a) data.set(x.subarray(a, z), k * WINDOW + (a - from))
    }
    const out = await model.run({ [model.inputs[0]]: { data, dims: [b, WINDOW, 1] } })
    const N = out['StatefulPartitionedCall:1'].data
    const O = out['StatefulPartitionedCall:2'].data
    for (let k = 0; k < b; k++) {
      const s = (k * FRAMES + OVERLAP / 2) * 88
      note.set(N.subarray(s, s + KEEP * 88), (w + k) * KEEP * 88)
      onset.set(O.subarray(s, s + KEEP * 88), (w + k) * KEEP * 88)
    }
    onProgress?.((w + b) / windows)
  }
  let frames = total
  while (frames > 1 && bpTime(frames - 1) > x.length / BP_SR) frames--
  return { frames, note: note.subarray(0, frames * 88), onset: onset.subarray(0, frames * 88), time: bpTime }
}

export interface RawNote { start: number; end: number; midi: number; amp: number; onset: number }
export interface DecodeOptions { onset: number; frame: number; minFrames: number; lo: number; hi: number; melodia?: boolean }

export function decodeNotes(p: Posteriors, o: DecodeOptions): RawNote[] {
  const T = p.frames, K = 88
  const lo = Math.max(0, o.lo - BP_MIDI0), hi = Math.min(K - 1, o.hi - BP_MIDI0)
  const energy = p.note.slice()
  for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) if (k < lo || k > hi) energy[t * K + k] = 0
  const frames = energy.slice()
  // Onsets inferred from sudden rises, rescaled to the strength of the predicted ones.
  const diff = new Float32Array(T * K)
  let maxOn = 0, maxDiff = 0
  for (let t = 2; t < T; t++) for (let k = lo; k <= hi; k++) {
    const i = t * K + k
    const d = Math.max(0, Math.min(frames[i] - frames[i - K], frames[i] - frames[i - 2 * K]))
    diff[i] = d
    if (d > maxDiff) maxDiff = d
    if (p.onset[i] > maxOn) maxOn = p.onset[i]
  }
  const on = new Float32Array(T * K)
  for (let t = 0; t < T; t++) for (let k = lo; k <= hi; k++) {
    const i = t * K + k
    on[i] = Math.max(p.onset[i], maxDiff ? (diff[i] * maxOn) / maxDiff : 0)
  }
  const notes: RawNote[] = []
  const TOL = 11
  const wipe = (t: number, k: number) => {
    energy[t * K + k] = 0
    if (k < K - 1) energy[t * K + k + 1] = 0
    if (k > 0) energy[t * K + k - 1] = 0
  }
  const push = (s: number, e: number, k: number) => {
    let a = 0
    for (let t = s; t < e; t++) a += frames[t * K + k]
    let onv = 0
    for (let t = Math.max(0, s - 2); t <= Math.min(T - 1, s + 2); t++) onv = Math.max(onv, p.onset[t * K + k])
    notes.push({ start: p.time(s), end: p.time(e), midi: k + BP_MIDI0, amp: a / (e - s), onset: onv })
  }
  for (let s = T - 2; s > 0; s--) for (let k = hi; k >= lo; k--) {
    const i = s * K + k
    if (on[i] < o.onset || on[i] <= on[i - K] || on[i] <= on[i + K]) continue
    let e = s + 1, q = 0
    while (e < T - 1 && q < TOL) { q = energy[e * K + k] < o.frame ? q + 1 : 0; e++ }
    e -= q
    if (e - s <= o.minFrames) continue
    for (let t = s; t < e; t++) wipe(t, k)
    push(s, e, k)
  }
  if (o.melodia !== false) {
    // Remaining sustained energy with no clear attack ("weak attack" notes), strongest first.
    const cand: number[] = []
    for (let i = 0; i < energy.length; i++) if (energy[i] > o.frame) cand.push(i)
    cand.sort((a, b) => energy[b] - energy[a])
    for (const i of cand) {
      if (energy[i] <= o.frame) continue
      const mid = Math.floor(i / K), k = i % K
      energy[i] = 0
      let e = mid + 1, q = 0
      while (e < T - 1 && q < TOL) { q = energy[e * K + k] < o.frame ? q + 1 : 0; wipe(e, k); e++ }
      e = e - 1 - q
      let s = mid - 1
      q = 0
      while (s > 0 && q < TOL) { q = energy[s * K + k] < o.frame ? q + 1 : 0; wipe(s, k); s-- }
      s = s + 1 + q
      if (e - s > o.minFrames) push(s, e, k)
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.midi - b.midi)
}

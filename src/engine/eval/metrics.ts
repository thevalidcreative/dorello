/** Note-level scores as in mir_eval: greedy one-to-one matching on onset, pitch and optionally offset. */
export interface EvalNote { midi: number; start: number; end: number }
export interface Score {
  precision: number; recall: number; f1: number
  /** F1 when note endings must match too (20% of duration or 50 ms). */
  f1Offset: number
  /** Correct pitch among notes whose onset matched. */
  pitchAccuracy: number
  /** Mean absolute onset error of matched notes, ms. */
  onsetErrorMs: number
  octaveErrors: number
}

const f = (p: number, r: number) => (p + r ? (2 * p * r) / (p + r) : 0)

function match(ref: EvalNote[], est: EvalNote[], ok: (a: EvalNote, b: EvalNote) => boolean) {
  const pairs: [number, number, number][] = []
  ref.forEach((a, i) => est.forEach((b, j) => { if (ok(a, b)) pairs.push([Math.abs(a.start - b.start), i, j]) }))
  pairs.sort((a, b) => a[0] - b[0])
  const ur = new Set<number>(), ue = new Set<number>()
  const out: [number, number][] = []
  for (const [, i, j] of pairs) if (!ur.has(i) && !ue.has(j)) { ur.add(i); ue.add(j); out.push([i, j]) }
  return out
}

export function scoreNotes(ref: EvalNote[], est: EvalNote[], onsetTol = 0.05): Score {
  const on = (a: EvalNote, b: EvalNote) => Math.abs(a.start - b.start) <= onsetTol
  const m = match(ref, est, (a, b) => on(a, b) && a.midi === b.midi)
  const mo = match(ref, est, (a, b) => on(a, b) && a.midi === b.midi && Math.abs(a.end - b.end) <= Math.max(0.05, 0.2 * (a.end - a.start)))
  const any = match(ref, est, (a, b) => on(a, b) && Math.abs(a.midi - b.midi) < 0.5)
  const loose = match(ref, est, on)
  const p = est.length ? m.length / est.length : 0, r = ref.length ? m.length / ref.length : 0
  const usedR = new Set(m.map((x) => x[0])), usedE = new Set(m.map((x) => x[1]))
  const oct = match(ref.filter((_, i) => !usedR.has(i)), est.filter((_, i) => !usedE.has(i)), (a, b) => on(a, b) && a.midi !== b.midi && Math.abs(a.midi - b.midi) % 12 === 0)
  return {
    precision: p, recall: r, f1: f(p, r),
    f1Offset: f(est.length ? mo.length / est.length : 0, ref.length ? mo.length / ref.length : 0),
    pitchAccuracy: loose.length ? any.length / loose.length : 0,
    onsetErrorMs: m.length ? (m.reduce((s, [i, j]) => s + Math.abs(ref[i].start - est[j].start), 0) / m.length) * 1000 : 0,
    octaveErrors: oct.length,
  }
}

export function scoreTimes(ref: number[], est: number[], tol = 0.05): { precision: number; recall: number; f1: number } {
  const s = scoreNotes(ref.map((t) => ({ midi: 0, start: t, end: t })), est.map((t) => ({ midi: 0, start: t, end: t })), tol)
  return { precision: s.precision, recall: s.recall, f1: s.f1 }
}

import type { InstrumentGuess, Note } from '../types'

/**
 * Turns raw detector evidence into the chance that the pitch really sounds at that moment.
 *
 * Logistic curves fitted on songs with known notes, after separation, each song weighted equally. On
 * four songs left out of the fit, stated and actual rates differ by 3.5 points on average for guitar and
 * keyboard, 3.6 for "other", and 19 for bass (two of the four have no usable bass after separation).
 * No sung ground truth was available: recognised singing borrows the curve of the same pitch tracker
 * (bass), and a vocal stem that does not sound like a voice is treated like "other".
 */
const CURVE = { bass: [2.5, -0.31], chordal: [8.81, -4.22], other: [11.18, -7.61] } as const
const VOICE = 0.15

export const soundsSung = (g: InstrumentGuess[]) => g.some((x) => x.label === 'Singing' && x.score >= VOICE)

export function calibrate(notes: Note[], sung: boolean): void {
  for (const n of notes) {
    const c = CURVE[n.stem === 'guitar' || n.stem === 'piano' ? 'chordal' : n.stem === 'bass' ? 'bass' : n.stem === 'vocals' && sung ? 'bass' : 'other']
    n.confidence = 1 / (1 + Math.exp(-(c[0] * n.confidence + c[1])))
  }
}
/** Notes less likely than this are left out rather than shown as doubtful. */
export const FLOOR = { strict: 0.5, balanced: 0.25, sensitive: 0.1 } as const

import type { Chord, KeyInfo } from '../types'
import { mod } from '../dsp/util'
import { pcName, pretty, scaleSteps } from './solfege'

export interface Quality { id: string; tones: number[]; label: string; name: string; /** complexity prior */ penalty: number }
export const QUALITIES: Quality[] = [
  { id: 'maj', tones: [0, 4, 7], label: '', name: 'major', penalty: 0 },
  { id: 'min', tones: [0, 3, 7], label: 'm', name: 'minor', penalty: 0 },
  { id: 'dim', tones: [0, 3, 6], label: '°', name: 'diminished', penalty: 0.03 },
  { id: 'aug', tones: [0, 4, 8], label: '+', name: 'augmented', penalty: 0.05 },
  { id: 'sus2', tones: [0, 2, 7], label: 'sus2', name: 'suspended second', penalty: 0.05 },
  { id: 'sus4', tones: [0, 5, 7], label: 'sus4', name: 'suspended fourth', penalty: 0.04 },
  { id: '7', tones: [0, 4, 7, 10], label: '7', name: 'dominant seventh', penalty: 0.02 },
  { id: 'maj7', tones: [0, 4, 7, 11], label: 'maj7', name: 'major seventh', penalty: 0.02 },
  { id: 'm7', tones: [0, 3, 7, 10], label: 'm7', name: 'minor seventh', penalty: 0.02 },
  { id: 'm7b5', tones: [0, 3, 6, 10], label: 'm7♭5', name: 'half-diminished', penalty: 0.04 },
  { id: 'dim7', tones: [0, 3, 6, 9], label: '°7', name: 'diminished seventh', penalty: 0.05 },
  { id: '9', tones: [0, 4, 7, 10, 2], label: '9', name: 'dominant ninth', penalty: 0.055 },
  { id: 'maj9', tones: [0, 4, 7, 11, 2], label: 'maj9', name: 'major ninth', penalty: 0.055 },
  { id: 'm9', tones: [0, 3, 7, 10, 2], label: 'm9', name: 'minor ninth', penalty: 0.055 },
]
const BY_ID = new Map(QUALITIES.map((q) => [q.id, q]))
export const quality = (id: string) => BY_ID.get(id) ?? QUALITIES[0]

export function chordName(c: Pick<Chord, 'root' | 'quality' | 'bass'>, key: KeyInfo): string {
  if (c.root < 0) return 'N.C.'
  const n = pcName(c.root, key) + quality(c.quality).label
  return c.bass >= 0 && c.bass !== c.root ? `${n}/${pcName(c.bass, key)}` : n
}
export const chordTones = (c: Pick<Chord, 'root' | 'quality'>) => (c.root < 0 ? [] : quality(c.quality).tones.map((t) => (c.root + t) % 12))

export function inversion(c: Pick<Chord, 'root' | 'quality' | 'bass'>): string {
  const i = c.root < 0 || c.bass < 0 ? -1 : chordTones(c).indexOf(c.bass)
  return i === 0 ? 'root position' : i === 1 ? '1st inversion' : i === 2 ? '2nd inversion' : i === 3 ? '3rd inversion' : i < 0 && c.root >= 0 ? 'slash bass' : ''
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII']
export function romanNumeral(c: Pick<Chord, 'root' | 'quality'>, key: KeyInfo): string {
  if (c.root < 0) return '–'
  const rel = mod(c.root - key.tonic, 12)
  const steps = scaleSteps(key.mode)
  let deg = steps.indexOf(rel), acc = ''
  if (deg < 0) {
    // Chromatic root: name it as a lowered degree, except ♯IV and the raised minor VI/VII.
    const up = steps.indexOf(mod(rel + 1, 12)), down = steps.indexOf(mod(rel - 1, 12))
    if (rel === 6 || (key.mode === 'minor' && (rel === 9 || rel === 11)) || up < 0) { deg = down; acc = '♯' } else { deg = up; acc = '♭' }
  }
  const q = quality(c.quality)
  const lower = q.tones.includes(3) && !q.tones.includes(4)
  const suffix = q.id === 'min' ? '' : q.id === 'm7' ? '7' : q.id === 'm9' ? '9' : q.id === 'm7b5' ? 'ø7' : q.label
  return acc + (lower ? ROMAN[deg].toLowerCase() : ROMAN[deg]) + suffix
}

/** Name the chord formed by a set of simultaneous MIDI notes, or null when no template fits. */
export function identifyChord(midis: number[]): Pick<Chord, 'root' | 'quality' | 'bass'> | null {
  const pcs = [...new Set(midis.map((m) => mod(m, 12)))]
  if (pcs.length < 3) return null
  const bass = mod(Math.min(...midis), 12)
  let best: { root: number; quality: string; s: number } | null = null
  for (let root = 0; root < 12; root++) for (const q of QUALITIES) {
    const t = q.tones.map((x) => (root + x) % 12)
    const hit = pcs.filter((p) => t.includes(p)).length
    const s = hit - 1.2 * (pcs.length - hit) - 0.9 * (t.length - hit) - q.penalty + (root === bass ? 0.15 : 0)
    if (!best || s > best.s) best = { root, quality: q.id, s }
  }
  return best && best.s >= 2 ? { root: best.root, quality: best.quality, bass } : null
}
export { pretty }

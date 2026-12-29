import type { KeyInfo, Mode } from '../types'
import { mod } from '../dsp/util'

/**
 * Note spelling and solfège.
 *
 * Convention (documented in README):
 *   raised   Do Di Re Ri Mi Fa Fi Sol Si La Li Ti
 *   lowered  Do Ra Re Me Mi Fa Se Sol Le La Te Ti
 * Movable Do puts Do on the tonic. Minor keys are either do-based (tonic = Do, scale
 * Do Re Me Fa Sol Le Te) or la-based (tonic = La, using the relative major's Do).
 * Fixed Do puts Do on C whatever the key.
 */
export type SolfegeSystem = 'movable' | 'fixed'
export type MinorSystem = 'do' | 'la'
/** auto = raised when the line moves up, lowered when it moves down, else the commonest functional name. */
export type ChromaticStyle = 'auto' | 'raised' | 'lowered' | 'accidentals'
export interface SolfegeSettings { system: SolfegeSystem; minor: MinorSystem; chromatic: ChromaticStyle }
export const DEFAULT_SOLFEGE: SolfegeSettings = { system: 'movable', minor: 'do', chromatic: 'auto' }

export const RAISED = ['Do', 'Di', 'Re', 'Ri', 'Mi', 'Fa', 'Fi', 'Sol', 'Si', 'La', 'Li', 'Ti'] as const
export const LOWERED = ['Do', 'Ra', 'Re', 'Me', 'Mi', 'Fa', 'Se', 'Sol', 'Le', 'La', 'Te', 'Ti'] as const
const NEUTRAL = ['Do', 'Di', 'Re', 'Me', 'Mi', 'Fa', 'Fi', 'Sol', 'Le', 'La', 'Te', 'Ti'] as const
const MAJOR = [0, 2, 4, 5, 7, 9, 11]
const MINOR = [0, 2, 3, 5, 7, 8, 10]
export const scaleSteps = (mode: Mode) => (mode === 'major' ? MAJOR : MINOR)

const LETTERS = 'CDEFGAB'
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11]
export const MAJOR_TONICS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
export const MINOR_TONICS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']
export const tonicName = (k: KeyInfo) => (k.mode === 'major' ? MAJOR_TONICS : MINOR_TONICS)[k.tonic]
export const keyName = (k: KeyInfo) => `${pretty(tonicName(k))} ${k.mode}`
export const relativeKey = (k: KeyInfo): KeyInfo =>
  k.mode === 'major' ? { tonic: mod(k.tonic - 3, 12), mode: 'minor' } : { tonic: mod(k.tonic + 3, 12), mode: 'major' }
export const pretty = (s: string) => s.replace(/##/g, '𝄪').replace(/#/g, '♯').replace(/(?<=[A-G♭])b/g, '♭')

/** Scale position used for spelling: which letter step, and the semitone that letter has in the key. */
const SPELL_MAJOR = [[0, 0], [0, 1], [1, 0], [2, -1], [2, 0], [3, 0], [3, 1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]]
const SPELL_MINOR = [[0, 0], [1, -1], [1, 0], [2, 0], [2, 1], [3, 0], [3, 1], [4, 0], [5, 0], [5, 1], [6, 0], [6, 1]]

export function spellPc(pc: number, key: KeyInfo): string {
  const tonic = tonicName(key)
  const rel = mod(pc - key.tonic, 12)
  const [step] = (key.mode === 'major' ? SPELL_MAJOR : SPELL_MINOR)[rel]
  const letter = (LETTERS.indexOf(tonic[0]) + step) % 7
  let acc = mod(pc - LETTER_PC[letter], 12)
  if (acc > 6) acc -= 12
  return LETTERS[letter] + (acc > 0 ? '#'.repeat(acc) : 'b'.repeat(-acc))
}
export const pcName = (pc: number, key: KeyInfo) => pretty(spellPc(mod(pc, 12), key))

/** Octave follows the written letter, so B♯3 and C4 share a pitch but not an octave number. */
export function noteName(midi: number, key: KeyInfo): string {
  const s = spellPc(mod(midi, 12), key)
  const acc = [...s.slice(1)].reduce((a, c) => a + (c === '#' ? 1 : -1), 0)
  return pretty(s) + (Math.floor((midi - acc) / 12) - 1)
}

/** Pitch class that carries "Do" under the given settings. */
export function doPitchClass(key: KeyInfo, s: SolfegeSettings): number {
  if (s.system === 'fixed') return 0
  return key.mode === 'minor' && s.minor === 'la' ? relativeKey(key).tonic : key.tonic
}

/** @param direction sign of the motion to the following note; only used by the "auto" style */
export function solfege(midi: number, key: KeyInfo, s: SolfegeSettings, direction = 0): string {
  const rel = mod(midi - doPitchClass(key, s), 12)
  if (s.chromatic === 'raised') return RAISED[rel]
  if (s.chromatic === 'lowered') return LOWERED[rel]
  if (s.system === 'fixed') {
    // The written accidental decides: F♯ is Fi, G♭ is Se.
    const name = spellPc(mod(midi, 12), key)
    const base = RAISED[LETTER_PC[LETTERS.indexOf(name[0])]]
    if (s.chromatic === 'accidentals') return pretty(base + name.slice(1)).replace(/b/g, '♭')
    // Enharmonics such as E♯ sound (and are sung) as the natural they coincide with.
    return name[1] === '#' ? RAISED[rel] : name[1] === 'b' ? LOWERED[rel] : base
  }
  const isChromatic = !MAJOR.includes(rel)
  if (!isChromatic) return RAISED[rel]
  if (s.chromatic === 'accidentals') return key.mode === 'minor' && s.minor === 'do' && MINOR.includes(rel) ? `${RAISED[rel + 1]}♭` : `${RAISED[rel - 1]}♯`
  // Diatonic members of a do-based minor scale always keep their lowered names.
  if (key.mode === 'minor' && s.minor === 'do' && MINOR.includes(rel)) return LOWERED[rel]
  return direction > 0 ? RAISED[rel] : direction < 0 ? LOWERED[rel] : NEUTRAL[rel]
}

/** "1".."7" with ♯/♭ relative to the key's own scale (major-scale numbering). */
export function scaleDegree(midi: number, key: KeyInfo): string {
  return ['1', '♭2', '2', '♭3', '3', '4', '♯4', '5', '♭6', '6', '♭7', '7'][mod(midi - key.tonic, 12)]
}
export const inKey = (midi: number, key: KeyInfo) => scaleSteps(key.mode).includes(mod(midi - key.tonic, 12))

export function scaleOf(key: KeyInfo, s: SolfegeSettings) {
  return scaleSteps(key.mode).map((x) => ({ name: pcName(key.tonic + x, key), solfege: solfege(key.tonic + x, key, s), pc: mod(key.tonic + x, 12) }))
}

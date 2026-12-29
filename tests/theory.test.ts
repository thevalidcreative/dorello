import { describe, expect, it } from 'vitest'
import { DEFAULT_SOLFEGE as D, LOWERED, RAISED, doPitchClass, inKey, keyName, noteName, relativeKey, scaleDegree, scaleOf, solfege } from '../src/engine/theory/solfege'
import { chordName, identifyChord, inversion, romanNumeral } from '../src/engine/theory/chords'
import { keyRegions, matchScales, scoreKeys } from '../src/engine/theory/key'
import type { KeyInfo } from '../src/engine/types'

const C: KeyInfo = { tonic: 0, mode: 'major' }, Dm: KeyInfo = { tonic: 2, mode: 'minor' }
const names = (k: KeyInfo, s = D) => scaleOf(k, s).map((x) => x.solfege).join(' ')

describe('solfège', () => {
  it('names the major scale the same way in all twelve keys', () => {
    for (let t = 0; t < 12; t++) expect(names({ tonic: t, mode: 'major' })).toBe('Do Re Mi Fa Sol La Ti')
  })
  it('supports both minor conventions', () => {
    expect(names(Dm)).toBe('Do Re Me Fa Sol Le Te')
    expect(names(Dm, { ...D, minor: 'la' })).toBe('La Ti Do Re Mi Fa Sol')
  })
  it('keeps Do on C in the fixed system', () => {
    const f = { ...D, system: 'fixed' as const }
    expect(names({ tonic: 7, mode: 'major' }, f)).toBe('Sol La Ti Do Re Mi Fi')
    expect(names({ tonic: 5, mode: 'major' }, f)).toBe('Fa Sol La Te Do Re Mi')
    expect(doPitchClass(Dm, f)).toBe(0)
  })
  it('uses raised syllables going up and lowered ones going down', () => {
    for (const pc of [1, 3, 6, 8, 10]) {
      expect(solfege(60 + pc, C, D, 1)).toBe(RAISED[pc])
      expect(solfege(60 + pc, C, D, -1)).toBe(LOWERED[pc])
      expect(solfege(60 + pc, C, { ...D, chromatic: 'raised' }, -1)).toBe(RAISED[pc])
      expect(solfege(60 + pc, C, { ...D, chromatic: 'lowered' }, 1)).toBe(LOWERED[pc])
    }
    expect(solfege(61, C, { ...D, chromatic: 'accidentals' })).toBe('Do♯')
  })
  it('follows the key while pitch stays put', () => {
    expect(solfege(67, C, D)).toBe('Sol')
    expect(solfege(67, { tonic: 7, mode: 'major' }, D)).toBe('Do')
    expect(noteName(67, C)).toBe('G4')
  })
  it('spells notes for the key, including octave borders', () => {
    expect(noteName(70, { tonic: 5, mode: 'major' })).toBe('B♭4')
    expect(noteName(66, { tonic: 7, mode: 'major' })).toBe('F♯4')
    expect(noteName(59, { tonic: 6, mode: 'major' })).toBe('B3')
    expect(noteName(60, C)).toBe('C4')
    expect(noteName(59, { tonic: 0, mode: 'minor' })).toMatch(/^(B3|C♭4)$/)
  })
  it('gives degrees, membership and relatives', () => {
    expect(scaleDegree(66, C)).toBe('♯4'); expect(scaleDegree(65, Dm)).toBe('♭3')
    expect(inKey(65, Dm)).toBe(true); expect(inKey(66, Dm)).toBe(false)
    expect(relativeKey({ tonic: 7, mode: 'major' })).toEqual({ tonic: 4, mode: 'minor' })
    expect(keyName({ tonic: 10, mode: 'major' })).toBe('B♭ major')
  })
})

describe('chords', () => {
  const n = (m: number[]) => { const c = identifyChord(m)!; return [chordName(c, C), romanNumeral(c, C), inversion(c)] }
  it('identifies qualities and inversions', () => {
    expect(n([60, 64, 67])).toEqual(['C', 'I', 'root position'])
    expect(n([64, 67, 72])).toEqual(['C/E', 'I', '1st inversion'])
    expect(n([55, 60, 64])).toEqual(['C/G', 'I', '2nd inversion'])
    expect(n([57, 60, 64])).toEqual(['Am', 'vi', 'root position'])
    expect(n([55, 59, 62, 65])).toEqual(['G7', 'V7', 'root position'])
    expect(n([59, 62, 65])[1]).toBe('vii°')
    expect(n([60, 64, 67, 71])[0]).toBe('Cmaj7')
    expect(n([62, 67, 69])[0]).toMatch(/sus/)
  })
  it('refuses clusters and pairs', () => { expect(identifyChord([60, 61, 62, 63])).toBeNull(); expect(identifyChord([60, 64])).toBeNull() })
  it('writes numerals in minor keys', () => {
    const am: KeyInfo = { tonic: 9, mode: 'minor' }
    const r = (root: number, quality: string) => romanNumeral({ root, quality }, am)
    expect([r(9, 'min'), r(2, 'min'), r(4, 'maj'), r(7, 'maj'), r(5, 'maj')]).toEqual(['i', 'iv', 'V', 'VII', 'VI'])
  })
})

describe('key detection', () => {
  const profile = (k: KeyInfo) => {
    const p = new Array<number>(12).fill(0)
    const steps = k.mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10], w = k.mode === 'major' ? [5, 2, 3, 2.5, 4, 2, 1.2] : [5, 2, 3.5, 2.5, 4, 1.8, 1.8]
    steps.forEach((s, i) => { p[(k.tonic + s) % 12] = w[i] })
    return p
  }
  it('recognises all 24 keys', () => {
    for (const mode of ['major', 'minor'] as const) for (let tonic = 0; tonic < 12; tonic++) {
      const s = scoreKeys(profile({ tonic, mode }))
      expect([s[0].tonic, s[0].mode], `${tonic} ${mode}`).toEqual([tonic, mode])
      expect(s.reduce((a, k) => a + k.confidence, 0)).toBeCloseTo(1, 5)
    }
  })
  it('is unsure about a chromatic cluster', () => { expect(scoreKeys(new Array(12).fill(1).map((_, i) => 1 + 0.01 * (i % 3)))[0].confidence).toBeLessThan(0.4) })
  it('finds a modulation and ignores a single borrowed chord', () => {
    const seq = (ks: KeyInfo[]) => ks.map((k) => Float32Array.from(profile(k)))
    const a = Array<KeyInfo>(40).fill({ tonic: 2, mode: 'major' }), b = Array<KeyInfo>(40).fill({ tonic: 5, mode: 'major' })
    const t = Array.from({ length: 80 }, (_, i) => i * 0.5)
    const r = keyRegions(seq([...a, ...b]), t)
    expect(r.map((x) => x.tonic)).toEqual([2, 5]); expect(Math.abs(r[1].start - 20)).toBeLessThan(3)
    const c = [...a, ...a]; c[30] = { tonic: 9, mode: 'major' }
    expect(keyRegions(seq(c), t)).toHaveLength(1)
  })
  it('matches modes', () => {
    const dor = [0, 2, 3, 5, 7, 9, 10], pc = new Array<number>(12).fill(0); dor.forEach((s, i) => { pc[(2 + s) % 12] = i ? 1 : 2.5 })
    expect(matchScales(pc, Dm)[0].id).toBe('dorian')
  })
})

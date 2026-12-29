import { describe, expect, it } from 'vitest'
import { PPQ, tickMap, writeMidi } from '../src/engine/io/midi'
import { barPosition, noteRows, toCsv, wavFile } from '../src/engine/io/exporters'
import { DEFAULT_SOLFEGE } from '../src/engine/theory/solfege'
import { readProject, writeProject, safeName } from '../src/state/projectFile'
import type { Beat, Note } from '../src/engine/types'
import type { Project } from '../src/state/types'

const beats: Beat[] = Array.from({ length: 33 }, (_, i) => ({ time: 0.4 + i * 0.5, bar: Math.floor(i / 4) + 1, beat: (i % 4) + 1 }))
const note = (midi: number, start: number, end: number, x: Partial<Note> = {}): Note => ({ id: `${midi}${start}`, stem: 'bass', midi, freq: 440, cents: 0, start, end, velocity: 90, confidence: 0.8, ...x })

/** Independent reader: returns tracks of absolute-tick events. */
function parse(d: Uint8Array) {
  const v = new DataView(d.buffer, d.byteOffset); let p = 14
  const tracks: { name: string; on: [number, number, number, number][]; off: [number, number][]; bends: number; tempos: [number, number][]; sig?: number[] }[] = []
  for (let k = 0; k < v.getUint16(10); k++) {
    expect(String.fromCharCode(...d.slice(p, p + 4))).toBe('MTrk')
    const end = p + 8 + v.getUint32(p + 4); p += 8
    let t = 0; const tr = { name: '', on: [], off: [], bends: 0, tempos: [] } as (typeof tracks)[0]
    while (p < end) {
      let dt = 0, b; do { b = d[p++]; dt = (dt << 7) | (b & 127) } while (b & 128)
      t += dt; const s = d[p++]
      if (s === 0xff) { const ty = d[p++], n = d[p++]; const data = d.slice(p, p + n); p += n; if (ty === 3) tr.name = new TextDecoder().decode(data); if (ty === 0x51) tr.tempos.push([t, (data[0] << 16) | (data[1] << 8) | data[2]]); if (ty === 0x58) tr.sig = [...data] } else if (s >> 4 === 0xc) p++
      else { const a = d[p++], c = d[p++]; if (s >> 4 === 9) tr.on.push([t, a, c, s & 15]); if (s >> 4 === 8) tr.off.push([t, a]); if (s >> 4 === 0xe) tr.bends++ }
    }
    expect(p).toBe(end); tracks.push(tr)
  }
  expect(p).toBe(d.length)
  return tracks
}

describe('MIDI', () => {
  const o = { title: 'Tëst', beats, beatsPerBar: 4, beatUnit: 4, bpm: 120 }
  it('puts beats on quarter notes and round-trips notes', () => {
    const d = writeMidi([{ stem: 'bass', name: 'Bass', notes: [note(40, 0.4, 0.9), note(40, 0.9, 1.4), note(43, 2.4, 3.4)] }, { stem: 'drums', name: 'Drums', drums: [{ id: 'd', time: 1.4, cls: 'snare', gm: 38, velocity: 100, confidence: 1 }] }], o)
    const [head, bass, drums] = parse(d)
    expect(head.name).toBe('Tëst'); expect(head.sig!.slice(0, 2)).toEqual([4, 2])
    const base = bass.on[0][0]
    expect(base % (4 * PPQ)).toBe(0)
    expect(bass.on.map((e) => (e[0] - base) / PPQ)).toEqual([0, 1, 4]); expect(bass.off.map((e) => (e[0] - base) / PPQ)).toEqual([1, 2, 6])
    expect(drums.on).toEqual([[base + 2 * PPQ, 38, 100, 9]])
    // Playing the tempo map back gives the original seconds.
    const sec = (tick: number) => { let s = 0; head.tempos.forEach(([t, us], i) => { const e = Math.min(tick, head.tempos[i + 1]?.[0] ?? Infinity); if (e > t) s += ((e - t) / PPQ) * (us / 1e6) }); return s }
    const lead = sec(base) - 0.4
    expect(sec(bass.on[2][0]) - lead).toBeCloseTo(2.4, 2)
  })
  it('writes pitch bends only when asked', () => {
    const n = note(40, 0.4, 1.4, { contour: { dt: 0.02, cents: Array.from({ length: 50 }, (_, i) => i * 3) } })
    expect(parse(writeMidi([{ stem: 'bass', name: 'B', notes: [n] }], o))[1].bends).toBe(0)
    expect(parse(writeMidi([{ stem: 'bass', name: 'B', notes: [n], bends: true }], o))[1].bends).toBeGreaterThan(10)
  })
  it('works without a beat grid', () => { expect(tickMap([], 4, 120).ticks(1)).toBe(2 * PPQ) })
})

describe('tables and audio', () => {
  it('describes notes in their key', () => {
    const [r] = noteRows([note(55, 1.4, 1.9)], () => ({ tonic: 0, mode: 'major' }), DEFAULT_SOLFEGE, beats, () => 'Bass, "low"')
    expect(r).toMatchObject({ note: 'G3', solfege: 'Sol', degree: '5', position: '1.3.00', duration: 0.5 })
    expect(toCsv([r]).split('\r\n')[1].startsWith('"Bass, ""low""",G3,Sol,5,55')).toBe(true)
  })
  it('stops spreadsheet formulas in names', () => { expect(toCsv([{ a: '=1+1' }])).toBe("a\r\n'=1+1\r\n") })
  it('counts positions in tempo-following beats', () => { expect(barPosition(0.4 + 5.5 * 0.5, beats)).toBe('2.2.50') })
  it('writes a valid WAV and limits overs', async () => {
    const b = new DataView(await wavFile({ l: Int16Array.of(100, 30000), r: Int16Array.of(-100, -30000), gain: 2 }, 44100).arrayBuffer())
    expect(b.byteLength).toBe(44 + 8); expect(b.getUint32(24, true)).toBe(44100)
    expect([b.getInt16(44, true), b.getInt16(46, true), b.getInt16(48, true), b.getInt16(50, true)]).toEqual([200, -200, 32767, -32768])
  })
})

describe('project files', () => {
  const project = { schema: 1, id: 'a', name: 'Song', createdAt: 1, updatedAt: 1, source: 'mix', meta: { duration: 2, fileName: 'x' }, analysis: null, keyOverride: { tonic: 3, mode: 'minor' }, stemNames: {}, audioBytes: 9, overview: [0.1] } as unknown as Project
  it('round-trips audio and edits', async () => {
    const f = writeProject(project, new Map([['mix', { l: Int16Array.of(1, 2, 3), r: Int16Array.of(4, 5, 6), gain: 1 }], ['bass', { l: Int16Array.of(-7), r: Int16Array.of(8), gain: 2 }]]))
    const r = await readProject(f, false)
    expect(r.project).toMatchObject({ name: 'Song', keyOverride: { tonic: 3, mode: 'minor' } }); expect(r.project.id).not.toBe('a')
    expect([...r.audio.get('mix')!.r]).toEqual([4, 5, 6]); expect(r.audio.get('bass')).toMatchObject({ gain: 2 }); expect([...r.audio.get('bass')!.l]).toEqual([-7])
  })
  it('opens files saved under the old name', async () => {
    const f = writeProject(project, new Map([['mix', { l: Int16Array.of(1), r: Int16Array.of(2), gain: 1 }]]))
    const old = new Blob(['SOLFA1\n', f.slice(7)])
    expect((await readProject(old, false)).project.name).toBe('Song')
  })
  it('rejects damaged and foreign files', async () => {
    const f = writeProject(project, new Map([['mix', { l: new Int16Array(500), r: new Int16Array(500), gain: 1 }]]))
    await expect(readProject(f.slice(0, f.size - 100), false)).rejects.toThrow(/damaged/)
    await expect(readProject(new Blob(['hello world, not a project']), false)).rejects.toThrow(/not a Dorello/)
    await expect(readProject(writeProject({ ...project, source: 'evil' } as unknown as Project, new Map()), false)).rejects.toThrow()
  })
  it('makes safe file names', () => { expect(safeName('a/b:c*?')).toBe('a b c'); expect(safeName('///')).toBe('song') })
})

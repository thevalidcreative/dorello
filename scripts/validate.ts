/**
 * Score the full pipeline against songs whose notes are known exactly.
 *   python3 scripts/make_ground_truth.py .validation
 *   npm run validate -- .validation [song] [--stems]
 * Uses separated stems (sep_*.wav) when present; --stems uses the clean ground-truth stems instead.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { analyse } from '../src/engine/pipeline'
import { scoreNotes, scoreTimes } from '../src/engine/eval/metrics'
import { chordName } from '../src/engine/theory/chords'
import { keyName } from '../src/engine/theory/solfege'
import { toMono } from '../src/engine/dsp/resample'
import type { StemId } from '../src/engine/types'
import type { ModelId } from '../src/engine/models/registry'
import { nodeInfer } from './node-infer'
import { readWav } from './wav-node'

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('--')))
const [root, only] = args.filter((a) => !a.startsWith('--'))
const FILES: Partial<Record<ModelId, string>> = { pitch: 'public/models/basic_pitch.onnx', drums: 'public/models/oaf_drums.onnx', beat: 'public/models/beat_this_small0.onnx', tagger: 'public/models/yamnet.onnx' }
const pct = (x: number) => (x * 100).toFixed(1).padStart(5)

/** Octave-folded notes: Slakh's samplers transpose notes outside an instrument's range. */
const fold = <T extends { midi: number }>(n: T) => ({ ...n, midi: n.midi % 12 })

async function main() {
  for (const song of readdirSync(root).filter((s) => existsSync(`${root}/${s}/truth.json`) && (!only || s === only))) {
    const dir = `${root}/${song}`
    const truth = JSON.parse(readFileSync(`${dir}/truth.json`, 'utf8'))
    const mix = readWav(`${dir}/mix.wav`)
    const cache = new Map<ModelId, ReturnType<typeof nodeInfer>>()
    const t0 = Date.now()
    const a = await analyse({
      sampleRate: mix.sr, mix: toMono(mix.ch[0], mix.ch[1]), separated: true,
      stem: (id: StemId) => {
        const f = `${dir}/${flags.has('--stems') ? '' : 'sep_'}${id}.wav`
        if (!existsSync(f)) return null
        const w = readWav(f); return toMono(w.ch[0], w.ch[1])
      },
    }, { model: (id) => { if (!cache.has(id)) cache.set(id, nodeInfer(FILES[id]!, 2)); return cache.get(id)! }, progress: () => {} })
    console.log(`\n== ${song} (${flags.has('--stems') ? 'clean stems' : 'separated stems'}) ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    console.log('stem     P     R     F1    F1+off pcF1  pitch  onset  ref/est')
    for (const id of ['bass', 'piano', 'guitar', 'other'] as const) {
      const ref = truth.tracks[id].map(([midi, start, end]: number[]) => ({ midi, start, end }))
      const est = a.notes.filter((n) => n.stem === id)
      const s = scoreNotes(ref, est)
      console.log(`${id.padEnd(7)}${pct(s.precision)} ${pct(s.recall)} ${pct(s.f1)} ${pct(s.f1Offset)} ${pct(scoreNotes(ref.map(fold), est.map(fold)).f1)} ${pct(s.pitchAccuracy)} ${s.onsetErrorMs.toFixed(0).padStart(4)}ms  ${ref.length}/${est.length} oct ${s.octaveErrors}`)
    }
    const G: Record<string, number[]> = { kick: [35, 36], snare: [37, 38, 39, 40], hihat: [42, 44, 46], tom: [41, 43, 45, 47, 48, 50], cymbal: [49, 51, 52, 53, 55, 57, 59] }
    console.log('drums ', Object.entries(G).map(([k, ms]) => { const s = scoreTimes(truth.tracks.drums.filter((d: number[]) => ms.includes(d[0])).map((d: number[]) => d[1]), a.drums.filter((d) => d.cls === k).map((d) => d.time)); return `${k} P${pct(s.precision)} R${pct(s.recall)}` }).join(' | '))
    console.log(`bpm ${a.rhythm.bpm.toFixed(2)} (truth ${truth.bpm})  metre ${a.rhythm.beatsPerBar}/${a.rhythm.beatUnit} (truth ${truth.beats})  downbeat F1 ${pct(scoreTimes(truth.downbeats, a.rhythm.downbeats, 0.07).f1)} feel ${a.rhythm.subdivision}`)
    console.log(`key ${keyName(a.key.best)} ${pct(a.key.best.confidence)}%  regions ${a.key.regions.map((r) => `${keyName(r)}@${r.start.toFixed(1)}`).join(', ')}  truth ${truth.keys.map((k: [string, number]) => `${k[0]}@${k[1].toFixed(1)}`).join(', ')}  tuning ${a.key.tuningCents.toFixed(1)}c`)
    // Chords: share of time with the right name.
    let ok = 0, rootOk = 0, all = 0
    if (truth.chords.length) {
    for (let t = truth.chords[0][1] + 0.05; t < truth.end; t += 0.05) {
      const c = truth.chords.find((x: [string, number, number]) => t >= x[1] && t < x[2]), e = a.chords.find((x) => t >= x.start && t < x.end)
      if (!c) continue
      all++
      const n = e ? chordName({ ...e, bass: e.root }, { tonic: 7, mode: 'major' }).replace('♯', '#').replace('B♭', 'A#') : ''
      if (n === c[0].replace('m7', 'm7')) ok++
      if (n.replace(/(m|maj|sus|dim|°|\d|\+|♭).*/, '') === c[0].replace(/(m|\d).*/, '')) rootOk++
    }
    console.log(`chords exact ${pct(ok / (all || 1))}% root ${pct(rootOk / (all || 1))}%  ${a.chords.map((c) => chordName(c, a.key.best)).join(' ')}`)
    }
    console.log('scale', a.scales[0]?.name, '| sections', a.sections.map((s) => `${s.label}@${s.start.toFixed(1)}`).join(' '), '| truth', truth.sections.map((s: [string, number]) => `${s[0]}@${s[1].toFixed(1)}`).join(' '))
    console.log('stems', a.stems.map((s) => `${s.id}${s.silent ? '(silent)' : ''}: ${s.instruments.map((i) => `${i.label} ${i.score.toFixed(2)}`).join(', ')}`).join('\n      '))
    console.log('drums patterns', a.drumAnalysis.patterns.length, 'fills at bars', a.drumAnalysis.fills.map((f) => f.bar), 'lead notes', a.notes.filter((n) => n.stem === 'guitar' && n.voice === 'lead').length, a.warnings.join(' / '))
  }
}
void main()

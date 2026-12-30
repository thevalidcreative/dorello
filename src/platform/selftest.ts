/** Runs inside the finished desktop app on every system (see DORELLO_SELFTEST in src-tauri/src/lib.rs). */
import { player } from '../audio/player'
import { decodeFile } from '../audio/decode'
import { canShare } from '../audio/shared'
import { keyName } from '../engine/theory/solfege'
import { STEMS } from '../engine/types'
import * as db from '../state/db'
import { enqueue, useQueue } from '../state/queue'
import { useSettings } from '../state/settings'
import { speeds } from '../state/capabilities'
import { computer, selftest } from './desktop'

/** Times faster than playing the song. */
const x = (perSecond?: number) => (perSecond ? +(1 / perSecond).toFixed(2) : null)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function runSelftest(names: string[]) {
  const problems: string[] = [], songs: object[] = []
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what) }
  const start = performance.now()
  let steps: string[] = []
  useQueue.subscribe((s) => { for (const x of s.items) { const l = `${x.name}: ${x.state} ${x.step}`; if (!steps.includes(l)) steps.push(l) } })
  try {
    for (const name of names) {
      if (name.startsWith('format ')) {
        try { const d = await decodeFile(new File([await selftest.file(name)], name)); check(Math.abs(d.meta.duration - 2.5) < 0.2 && d.meta.peak > 0.05, `${name}: decoded wrongly`) } catch (e) { problems.push(e instanceof Error ? e.message : String(e)) }
        continue
      }
      steps = []
      const whole = name.includes('whole'), t0 = performance.now()
      enqueue([new File([await selftest.file(name)], name)], whole)
      const key = useQueue.getState().items.at(-1)!.key
      const item = () => useQueue.getState().items.find((x) => x.key === key)!
      while (item().state === 'waiting' || item().state === 'working') await wait(200)
      const seconds = (performance.now() - t0) / 1000
      if (item().state !== 'done') { problems.push(`${name}: ${item().error}`); songs.push({ name, steps }); continue }
      // Everything is read back from disk, not from memory.
      const p = (await db.loadProject(item().projectId!))!, audio = await db.loadAudio(p.id, canShare), a = p.analysis!
      check((await db.listProjects()).some((x) => x.id === p.id), `${name}: not in the library`)
      check(STEMS.every((s) => audio.has(s)) === !whole, `${name}: tracks ${[...audio.keys()].join()}`)
      for (const [k, t] of audio) check(Math.abs(t.l.length / 44100 - p.meta.duration) < 0.05, `${name}: ${k} has the wrong length`)
      if (!whole) {
        // The parts must add up to the song.
        const mix = audio.get('mix')!; let err = 0, ref = 0
        for (let i = 0; i < mix.l.length; i += 97) { let s = 0; for (const id of STEMS) { const t = audio.get(id)!; s += t.l[i] * t.gain } err += (s - mix.l[i]) ** 2; ref += mix.l[i] ** 2 }
        check(err < 0.1 * ref, `${name}: the parts do not add up (${(err / ref).toFixed(3)})`)
      }
      check(a.notes.length > 20, `${name}: only ${a.notes.length} notes`)
      if (name.startsWith('demo')) {
        check(keyName(a.key.best) === 'G major', `${name}: key ${keyName(a.key.best)}`)
        check(Math.abs(a.rhythm.bpm - 112) < 1.5, `${name}: ${a.rhythm.bpm} BPM`)
      }
      songs.push({ name, length: Math.round(p.meta.duration), seconds: +seconds.toFixed(1), key: keyName(a.key.best), bpm: +a.rhythm.bpm.toFixed(1), notes: a.notes.length, drums: a.drums.length, chords: a.chords.length, splitOn: a.backend, splitSpeed: x(speeds().native), readSpeed: x(speeds().analysis), steps })
      player.load(audio, p.meta.duration)
    }
    // Some systems only allow sound after a click, so this is reported but does not fail the test.
    let played: number | string = 0
    try { player.toggle(); await wait(2500); played = player.position; player.pause() } catch (e) { played = String(e) }
    const c = await computer()
    const report = { ok: !problems.length, problems, songs, played, computer: c, device: useSettings.getState().device, sharedMemory: canShare, isolated: globalThis.crossOriginIsolated, webView: navigator.userAgent, total: Math.round((performance.now() - start) / 1000) }
    await selftest.done(report, report.ok)
  } catch (e) { await selftest.done({ ok: false, problems: [...problems, e instanceof Error ? `${e.message}\n${e.stack}` : String(e)], songs, steps }, false) }
}

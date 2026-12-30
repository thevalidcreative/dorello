// Lets the installed desktop app analyse songs by itself and checks its report.
// Usage: node scripts/selftest.mjs <path to the app> [seconds of a long song, made with ffmpeg]
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const [app, long] = [resolve(process.argv[2]), Number(process.argv[3] ?? 0)]
const dir = mkdtempSync(join(tmpdir(), 'dorello-self-')), songs = join(dir, 'songs'), report = join(dir, 'report.json')
for (const d of [songs, join(dir, 'library')]) mkdirSync(d)
copyFileSync('public/demo/demo-in-g.mp3', join(songs, 'demo.mp3'))
copyFileSync('public/demo/demo-in-g.mp3', join(songs, 'demo whole.mp3'))
for (const f of readdirSync('e2e/audio')) copyFileSync(join('e2e/audio', f), join(songs, `format ${f}`))
// Safari's engine refuses FLAC files from recent versions of FFmpeg, so one is made with whatever is installed.
try { execFileSync('ffmpeg', ['-v', 'error', '-ss', '6', '-t', '2.5', '-i', 'public/demo/demo-in-g.mp3', join(songs, 'format fresh.flac')]) } catch { console.log('No ffmpeg here: the fresh FLAC file is left out.') }
if (long) execFileSync('ffmpeg', ['-v', 'error', '-stream_loop', '-1', '-i', 'public/demo/demo-in-g.mp3', '-t', String(long), '-b:a', '192k', join(songs, 'demo-long.mp3')])

const limit = 25 * 60_000
const child = spawn(app, [], { stdio: 'inherit', env: { DORELLO_MODELS: join(dir, 'models'), ...process.env, DORELLO_SELFTEST: songs, DORELLO_SELFTEST_REPORT: report, DORELLO_LIBRARY: join(dir, 'library') } })
const timer = setTimeout(() => { console.log('The app did not finish in time.'); child.kill() }, limit)
const code = await new Promise((r) => { child.on('exit', (c, s) => r(c ?? s)); child.on('error', (e) => r(e.message)) })
clearTimeout(timer)
if (!existsSync(report)) { console.log(`::error::The app stopped without a report (${code})`); process.exit(1) }
const r = JSON.parse(readFileSync(report, 'utf8'))
console.log(JSON.stringify(r, null, 1))
const v = r.computer?.verdict
const line = [`${process.platform}: ${r.ok ? 'passed' : `FAILED ${r.problems.join('; ')}`}`, ...r.songs.map((s) => `${s.name} ${s.length} s took ${s.seconds} s, split at ${s.splitSpeed}x on ${s.splitOn ?? 'nothing'}, read at ${s.readSpeed}x, ${s.key}, ${s.notes} notes`), v && `processor ${v.processor} s, graphics ${v.graphics} s, ${v.problem ?? 'no problem'}`, `played ${r.played}`, r.webView].filter(Boolean)
if (process.env.GITHUB_STEP_SUMMARY) { console.log(`::${r.ok ? 'notice' : 'error'} title=Self-test ${process.platform}::${line.join('%0A')}`); appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Self-test on ${process.platform}\n\n${line.map((l) => `- ${l}`).join('\n')}\n`) }
process.exit(r.ok ? 0 : 1)

// Clicks through the built desktop app, on Linux (through WebKitWebDriver) and Windows (through Playwright).
// Usage: node e2e/desktop.mjs <path to the app>
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'

const app = resolve(process.argv[2]), win = process.platform === 'win32', port = 9517
const dir = mkdtempSync(join(tmpdir(), 'dorello-')), lib = join(dir, 'library'), out = join(dir, 'exports'), songs = join(dir, 'songs'), shots = resolve('test-results/desktop')
for (const d of [lib, out, songs, shots]) mkdirSync(d, { recursive: true })
for (const f of ['first.mp3', 'second.mp3']) copyFileSync('public/demo/demo-in-g.mp3', join(songs, f))
writeFileSync(join(songs, 'broken.mp3'), 'this is not audio')

const env = { ...process.env, TAURI_AUTOMATION: 'true', TAURI_WEBVIEW_AUTOMATION: 'true', DORELLO_LIBRARY: lib, DORELLO_EXPORTS: out, DORELLO_MODELS: process.env.DORELLO_MODELS ?? join(dir, 'models') }
const driver = win ? null : spawn('WebKitWebDriver', [`--port=${port}`], { stdio: 'ignore', env })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const rq = async (method, path, body) => {
  const v = (await (await fetch(`http://127.0.0.1:${port}${path}`, { method, ...(body && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) })).json()).value
  if (v?.error) throw new Error(`${v.error}: ${v.message}`)
  return v
}
let S = '', fails = 0, running = null, browser = null, page = null
const ok = (name, good, extra = '') => { if (!good) fails++; console.log(good ? 'PASS' : 'FAIL', name, extra) }
const attach = async () => {
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; !(await fetch(`${url}/json/version`).then((r) => r.ok, () => false)); i++) { if (i > 60) throw new Error(`no window to attach to (app ${running.exitCode ?? 'running'})`); await wait(500) }
  browser = await chromium.connectOverCDP(url)
  const context = browser.contexts()[0]
  page = context.pages()[0] ?? (await context.waitForEvent('page'))
  page.setDefaultTimeout(15_000)
}
const start = async () => {
  if (win) {
    running = spawn(app, [], { stdio: 'inherit', env: { ...env, DORELLO_DEBUG_PORT: `${port}` } })
    await attach()
  } else {
    S = `/session/${(await rq('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: app } } } })).sessionId}`
    await rq('POST', `${S}/timeouts`, { script: 60_000 })
  }
  await until('the window', '!!document.querySelector("header")', 30_000)
}
const stop = async () => {
  if (!win) await rq('DELETE', S).catch(() => {})
  else if (running) { try { execFileSync('taskkill', ['/pid', `${running.pid}`, '/t', '/f'], { stdio: 'ignore' }) } catch { /* It has closed already. */ } running = null }
  await wait(1500)
}
const js = (code) => (win ? page.evaluate(`(() => { ${code} })()`) : rq('POST', `${S}/execute/sync`, { script: code, args: [] }))
const text = () => js('return document.body.innerText')
const until = async (what, code, ms = 15_000) => { const t = Date.now(); while (!(await js(`return ${code}`).catch(() => false))) { if (Date.now() - t > ms) throw new Error(`waited ${ms / 1000} s for ${what}. On screen: ${(await text()).slice(0, 500)}`); await wait(250) } }
const seen = (t, ms) => until(`"${t}"`, `document.body.innerText.includes(${JSON.stringify(t)})`, ms)
const find = async (using, value) => Object.entries(await rq('POST', `${S}/element`, { using, value }))[0]
const press = async (xpath) => {
  if (win) return page.locator(`xpath=${xpath}`).first().click()
  const [key, id] = await find('xpath', xpath)
  await rq('POST', `${S}/execute/sync`, { script: 'arguments[0].scrollIntoView({ block: "center" })', args: [{ [key]: id }] })
  await rq('POST', `${S}/element/${id}/click`, {})
}
const click = (name) => press(`//*[self::button or self::a or @role="tab" or @role="radio"][normalize-space(.)="${name}" or @aria-label="${name}"]`)
const go = async (name) => { await js(`document.querySelector('nav a[href="/${name.toLowerCase()}"]').click()`); await wait(300) }
const pressDelete = async () => {
  await js('document.activeElement?.blur()')
  if (win) await page.keyboard.press('Delete')
  else await rq('POST', `${S}/actions`, { actions: [{ type: 'key', id: 'k', actions: ['keyDown', 'keyUp'].map((type) => ({ type, value: '\uE017' })) }] })
}
const choose = async (...names) => {
  const files = names.map((f) => join(songs, f))
  if (win) return page.locator('input[type=file]').first().setInputFiles(files)
  await rq('POST', `${S}/element/${(await find('css selector', 'input[type=file]'))[1]}/value`, { text: files.join('\n') })
}
const shot = async (n) => writeFileSync(join(shots, `${n}.png`), win ? await page.screenshot() : Buffer.from(await rq('GET', `${S}/screenshot`), 'base64'))
const folders = () => readdirSync(lib)
const song = (f) => JSON.parse(readFileSync(join(lib, f, 'song.json'), 'utf8'))
const exported = async (name, button) => { await click(button); const p = join(out, name); for (let i = 0; i < 60 && !existsSync(p); i++) await wait(250); await wait(300); return existsSync(p) ? readFileSync(p) : Buffer.alloc(0) }

try {
  await wait(1500); await start()
  ok('the app starts', (await text()).includes('Drop songs here, or browse')); await shot('home')

  // Many songs at once, one of them broken.
  await choose('first.mp3', 'broken.mp3', 'second.mp3')
  await seen('of 3 finished'); ok('several songs open the queue', true); await wait(1500); await shot('queue')
  await seen('2 of 3 finished', 600_000)
  const q = await text(); ok('a broken file fails alone', q.includes('Failed') && q.includes("can't decode broken.mp3")); await shot('queue-done')
  ok('songs are folders on disk', folders().length === 2 && folders().every((f) => ['song.json', 'mix.wav', 'drums.wav', 'bass.wav', 'vocals.wav', 'guitar.wav', 'piano.wav', 'other.wav'].every((x) => existsSync(join(lib, f, x)))), folders().join(', '))
  ok('key, tempo and notes', folders().every((f) => { const a = song(f).analysis; return a.key.best.tonic === 7 && Math.abs(a.rhythm.bpm - 112) < 1.5 && a.notes.length > 200 }))

  // Open one, play it, correct it.
  await go('Library'); await until('two songs', 'document.querySelectorAll("li a[href*=studio]").length === 2'); await shot('library')
  await press('(//li//a[contains(@href, "studio")])[1]')
  await until('the studio', '!!document.querySelector("[role=tab]")'); const id = (await js('return location.pathname')).split('/').pop(), mine = folders().find((f) => f.endsWith(`[${id}]`))
  await click('Play'); await wait(2500); const clock = await js('return document.querySelector("[role=toolbar]").innerText.split("\\n").join(" ")'); await click('Pause')
  ok('it plays', /0:0[1-9]/.test(clock) || !!process.env.NO_SOUND, clock.slice(0, 30)); await shot('studio')
  const before = song(mine).analysis.notes.length
  await click('Note'); await click('Next note'); await pressDelete(); await wait(1500)
  ok('a correction reaches the disk', song(mine).analysis.notes.length === before - 1)
  await click('Practice'); await click('1 bar'); await click('Theory'); await shot('theory')

  // Export through the desktop's own file saving.
  await click('Export'); const name = song(mine).name
  ok('export MIDI', (await exported(`${name}.mid`, 'All parts, one track each')).subarray(0, 4).toString() === 'MThd')
  ok('export notes', (await exported(`${name} notes.csv`, 'Notes CSV')).toString().trim().split('\n').length === before)
  await js('window.mark = 1'); const project = await exported(`${name}.dorello`, 'Save project file'); ok('export project', project.subarray(0, 7).toString() === 'DORELL1' && project.length > 40e6, `${(project.length / 1e6).toFixed(0)} MB`)
  // The debugging connection reports every message to the app and may break off after one of this size. The app itself must not.
  await wait(1000)
  if (win && (!browser.isConnected() || page.isClosed())) { console.log('NOTE the debugging connection closed; attaching again'); await attach() }
  ok('the app carries on after a large export', (running?.exitCode ?? null) === null && (await js('return window.mark')) === 1); await shot('export')

  // Stop a running analysis, then start over.
  await js('document.querySelector("header a[href=\\"/\\"]").click()'); await seen('Drop songs here'); await choose('first.mp3'); await seen('How should it be read'); await shot('prepare')
  await click('Analyse this song'); await seen('Separating instruments'); await wait(4000); await shot('working'); await click('Cancel')
  await seen('This song is not analysed yet'); ok('cancel', true)
  await click('Analyse without splitting'); await until('notes', '!!document.querySelector("[role=tab]")', 120_000); ok('whole song after cancelling', (await text()).includes('All notes'))
  await wait(800)

  // Everything is still there after closing the app.
  await stop(); await start(); await go('Library'); await until('three songs', 'document.querySelectorAll("li a[href*=studio]").length === 3'); ok('songs survive a restart', true)
  await js(`document.querySelector('a[href="/studio/${id}"]').click()`); await until('the studio', '!!document.querySelector("[role=tab]")'); ok('corrections survive a restart', song(mine).analysis.notes.length === before - 1)
  await js('document.querySelector("header a[href=\\"/library\\"]").click()'); await until('the library', 'document.querySelectorAll("li a[href*=studio]").length === 3')
  await press(`//li[.//a[@href="/studio/${id}"]]//button[starts-with(@aria-label, "Delete")]`); await wait(300); await click('Delete'); await until('two songs', 'document.querySelectorAll("li a[href*=studio]").length === 2')
  ok('delete removes the folder', !folders().includes(mine))

  await go('Settings'); await seen('Split songs on'); await wait(500); const st = await text(); ok('settings show the comparison', /not used|graphics card \d/.test(st), st.match(/(Your graphics card is not used|For 8 seconds)[^\n]*/)?.[0]); await shot('settings')
} catch (e) { fails++; console.log('CRASH', e.message)
  if (win) console.log(`NOTE app ${running?.exitCode ?? 'running'}, connected ${browser?.isConnected()}, page closed ${page?.isClosed()}, windows ${await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.text(), (x) => x.message)}`)
  await shot('crash').catch(() => {}) }
await stop(); driver?.kill()
console.log(`${fails} failures`); process.exit(fails ? 1 : 0)

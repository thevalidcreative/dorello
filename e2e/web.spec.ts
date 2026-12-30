import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const DEMO = 'public/demo/demo-in-g.mp3'
const file = (page: Page) => page.locator('input[type=file]')
const saved = async (page: Page) => { await page.waitForTimeout(700); await expect(page.getByText('Saved', { exact: true })).toBeAttached() }
const phone = (name: string) => name === 'iphone' || name === 'android'

/** Opens the demo and reads it, returning once the notes are on screen. */
async function read(page: Page, how: 'Whole song' | 'Split into instruments', path = DEMO) {
  await page.goto('/')
  await file(page).setInputFiles(path)
  await page.getByRole('radio', { name: how }).click()
  await page.getByRole('button', { name: 'Analyse this song' }).click()
  await expect(page.getByRole('button', { name: 'Details', exact: true }).or(page.getByRole('tab', { name: 'Theory' })).first()).toBeVisible({ timeout: 170_000 })
  await saved(page)
}
async function details(page: Page, tab: string, mobile: boolean) {
  if (mobile && !(await page.getByRole('tab', { name: tab }).isVisible())) await page.getByRole('button', { name: 'Details', exact: true }).click()
  await page.getByRole('tab', { name: tab }).click()
}
const download = async (page: Page, button: string) => {
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: button, exact: true }).click()])
  return { name: d.suggestedFilename(), data: readFileSync(await d.path()) }
}
/** Some test machines have no sound device, which stops the audio clock in some browsers. */
const hasClock = (page: Page) => page.evaluate(async () => { const c = new AudioContext(); void c.resume(); await new Promise((r) => setTimeout(r, 1200)); const t = c.currentTime; void c.close(); return t > 0.3 })

test('reads a whole song, plays, edits, exports and keeps it', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const mobile = phone(info.project.name)
  await read(page, 'Whole song')
  await details(page, 'Theory', mobile)
  await expect(page.getByRole('tabpanel')).toContainText('G major')
  await expect(page.getByRole('tabpanel')).toContainText(/Tempo11[12](\.\d)? BPM/)

  await details(page, 'Export', mobile)
  const midi = await download(page, 'All parts, one track each')
  expect(midi.name).toMatch(/\.mid$/); expect(midi.data.subarray(0, 4).toString()).toBe('MThd')
  const notes = (await download(page, 'Notes CSV')).data.toString().trim().split('\n')
  expect(notes.length).toBeGreaterThan(250)
  const project = await download(page, 'Save project file')
  expect(project.data.subarray(0, 7).toString()).toBe('DORELL1')

  if (!mobile) {
    // Delete a note, take it back, delete it again: the saved song must follow.
    await page.getByRole('tab', { name: 'Note' }).click()
    await page.getByRole('button', { name: 'Next note' }).click()
    await page.locator('body').press('Delete'); await page.locator('body').press('Control+z')
    await page.getByRole('button', { name: 'Next note' }).click(); await page.locator('body').press('Delete')
    await saved(page)
    await page.reload()
    await page.getByRole('tab', { name: 'Export' }).click()
    expect((await download(page, 'Notes CSV')).data.toString().trim().split('\n').length).toBe(notes.length - 1)
  }

  if (await hasClock(page)) {
    if (mobile) await page.reload()
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect(page.getByRole('toolbar')).toContainText(/0:0[2-9]\.\d\d/, { timeout: 8000 })
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
  } else info.annotations.push({ type: 'note', description: 'no sound device: playback not tested here' })

  // The project file opens as a second copy, and one can be deleted.
  await page.goto('/library')
  await file(page).setInputFiles({ name: 'song.dorello', mimeType: 'application/octet-stream', buffer: project.data })
  await expect(page).toHaveURL(/studio/)
  await page.goto('/library')
  await expect(page.getByRole('link', { name: /Demo in G/ })).toHaveCount(2)
  await page.getByRole('button', { name: /^Delete Demo/ }).first().click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByRole('link', { name: /Demo in G/ })).toHaveCount(1)
  expect(errors).toEqual([])
})

test('phones start with the light mode and nothing runs off the screen', async ({ page }, info) => {
  test.skip(!phone(info.project.name), 'phones only')
  await page.goto('/')
  await file(page).setInputFiles(DEMO)
  await expect(page.getByRole('radio', { name: 'Whole song' })).toBeChecked()
  for (const path of ['/', '/library', '/settings']) {
    await page.goto(path)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0)
  }
})

test('splits a song into instruments', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'one engine is enough for a 136 MB download')
  test.setTimeout(420_000)
  await page.goto('/')
  await file(page).setInputFiles(DEMO)
  await page.getByRole('button', { name: 'Analyse this song' }).click()
  await expect(page.getByRole('tab', { name: 'Theory' })).toBeVisible({ timeout: 400_000 })
  for (const s of ['Drums', 'Bass', 'Lead / guitar', 'Keyboard']) await expect(page.getByRole('button', { name: `Mute ${s}` })).toBeVisible()
  await page.getByRole('tab', { name: 'Export' }).click()
  const stems = page.locator('section', { has: page.getByRole('heading', { name: 'Audio stems' }) })
  const [d] = await Promise.all([page.waitForEvent('download'), stems.getByRole('button', { name: 'Bass' }).click()])
  const wav = readFileSync(await d.path())
  expect(wav.subarray(0, 4).toString()).toBe('RIFF'); expect(wav.length).toBeGreaterThan(6e6)
})

test('opens every common audio format', async ({ page }, info) => {
  test.skip(phone(info.project.name), 'the same engines as the desktop projects')
  const have = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
  test.skip(!have, 'needs ffmpeg to make the files')
  const failed: string[] = []
  for (const ext of ['wav', 'flac', 'mp3', 'm4a', 'ogg']) {
    const out = info.outputPath(`tone.${ext}`)
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-t', '6', '-i', DEMO, '-ar', '44100', ...(ext === 'ogg' ? ['-c:a', 'libvorbis'] : []), out])
    expect(existsSync(out)).toBe(true)
    await page.goto('/')
    await file(page).setInputFiles(out)
    const ready = page.getByRole('button', { name: 'Analyse this song' }), alert = page.getByRole('alert')
    await expect(ready.or(alert).first(), ext).toBeVisible()
    if (await alert.isVisible()) failed.push(`${ext}: ${await alert.innerText()}`)
  }
  expect(failed).toEqual([])
})

test('explains files and addresses it cannot open', async ({ page }) => {
  await page.goto('/')
  await file(page).setInputFiles({ name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('this is not audio') })
  await expect(page.getByRole('alert')).toContainText("can't decode")
  await file(page).setInputFiles({ name: 'text.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') })
  await expect(page.getByRole('alert')).toContainText('not an audio file')
  await page.goto('/studio/nope'); await expect(page.getByRole('heading', { name: /not in this browser/ })).toBeVisible()
  await page.goto('/zzz'); await expect(page.getByRole('heading', { name: 'There is no page here' })).toBeVisible()
  // The queue belongs to the desktop app.
  await page.goto('/queue'); await expect(page.getByRole('heading', { name: 'There is no page here' })).toBeVisible()
  await page.goto('/'); await expect(page.getByRole('link', { name: 'desktop app' })).toHaveAttribute('href', /github\.com\/thevalidcreative\/dorello\/releases/)
})

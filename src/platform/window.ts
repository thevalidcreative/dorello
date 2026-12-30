import { getCurrentWindow } from '@tauri-apps/api/window'
import { ask } from '@tauri-apps/plugin-dialog'
import { useJob } from '../state/job'
import { queueBusy } from '../state/queue'
import { useStudio } from '../state/studio'
import { selftest } from './desktop'

/** What a browser tab would do by itself: warn before losing work, and store the last edit. */
export async function setUpWindow() {
  await getCurrentWindow().onCloseRequested(async (e) => {
    if ((useJob.getState().running || queueBusy()) && !(await ask('An analysis is still running. Closing the window stops it.', { title: 'Close Dorello?', kind: 'warning', okLabel: 'Close', cancelLabel: 'Keep working' }))) { e.preventDefault(); return }
    await useStudio.getState().flush()
  })
  const songs = await selftest.songs()
  if (songs) await (await import('./selftest')).runSelftest(songs)
}

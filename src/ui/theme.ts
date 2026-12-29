import type { StemId } from '../engine/types'
import { mod } from '../engine/dsp/util'

/** Colour is reserved for musical data: one hue per stem, or one per scale degree. */
export const STEM_COLOR: Record<StemId, string> = { drums: '#c9c1ae', bass: '#ea7f62', vocals: '#e7b850', guitar: '#7fc08a', piano: '#6fabe6', other: '#bd95d6' }
export const STEM_NAME: Record<StemId, string> = { drums: 'Drums', bass: 'Bass', vocals: 'Vocals', guitar: 'Lead / guitar', piano: 'Keyboard', other: 'Other' }
/** Do red … Ti magenta, the order used by classroom solfège colour sets. Chromatics sit between neighbours, muted. */
const DEGREE = ['#ea5b52', '#a8624f', '#f0924a', '#a98c4c', '#ecd04f', '#83c765', '#5b9a72', '#3fbfa6', '#4f8ba0', '#6b9bf2', '#8576b8', '#d77fd9']
export const degreeColor = (midi: number, doPc: number) => DEGREE[mod(midi - doPc, 12)]
export const C = { bg: '#151719', panel: '#1b1e20', raised: '#25282b', line: '#2f3337', soft: '#212427', text: '#eceae4', dim: '#a5a8ac', faint: '#85898e' }
export const FONT = "'Archivo Variable', system-ui, sans-serif"
export const time = (t: number, ms = false) => {
  const s = Math.max(0, t), m = Math.floor(s / 60)
  return `${m}:${ms ? (s % 60).toFixed(2).padStart(5, '0') : String(Math.floor(s % 60)).padStart(2, '0')}`
}
export const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)
export const pct = (x: number) => `${Math.round(x * 100)}%`

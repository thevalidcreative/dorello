import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_SOLFEGE } from '../engine/theory/solfege'
import type { Settings } from './types'

export const DEFAULT_SETTINGS: Settings = {
  solfege: DEFAULT_SOLFEGE, followModulation: true, sensitivity: 'balanced', backend: 'wasm', device: 'auto', noteLabel: 'both', colorBy: 'stem',
  presets: { bass: 'bass', vocals: 'synth', guitar: 'guitar', piano: 'piano', other: 'strings' }, midiBends: false,
}
export const useSettings = create<Settings & { set: (p: Partial<Settings>) => void }>()(
  persist((set) => ({ ...DEFAULT_SETTINGS, set: (p) => set(p) }), { name: 'dorelo-settings', version: 1, merge: (saved, cur) => ({ ...cur, ...(saved as object) }) }),
)

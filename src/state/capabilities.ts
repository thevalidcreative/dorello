import { canShare } from '../audio/shared'
import { desktop } from '../platform/desktop'
export interface Capabilities { isolated: boolean; threads: number; memoryGB: number | null; webgpu: { ok: boolean; name: string } }
let cached: Promise<Capabilities> | null = null

/** What this browser can really do. A software-rendered GPU adapter counts as no GPU. */
export function capabilities(): Promise<Capabilities> {
  cached ??= (async () => {
    let webgpu = { ok: false, name: '' }
    try {
      const gpu = (navigator as { gpu?: { requestAdapter(o?: object): Promise<{ info?: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean }; isFallbackAdapter?: boolean; limits: { maxStorageBufferBindingSize: number } } | null> } }).gpu
      const a = await gpu?.requestAdapter({ powerPreference: 'high-performance' })
      if (a) {
        const soft = a.isFallbackAdapter || a.info?.isFallbackAdapter || /swiftshader|llvmpipe/i.test(`${a.info?.architecture} ${a.info?.description} ${a.info?.vendor}`)
        webgpu = { ok: !soft && a.limits.maxStorageBufferBindingSize >= 128 * 2 ** 20, name: [a.info?.vendor, a.info?.architecture].filter(Boolean).join(' ') }
      }
    } catch { /* no usable GPU */ }
    return {
      isolated: canShare, threads: navigator.hardwareConcurrency || 1,
      memoryGB: (navigator as { deviceMemory?: number }).deviceMemory ?? null, webgpu,
    }
  })()
  return cached
}

/** Phones and tablets stop a page that uses more than about 1 to 2 GB, so they get lighter defaults. */
export const isMobile = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)

/** Peak memory of an analysis in MB: decoded audio, stored stems and the separator itself. */
export function memoryEstimate(seconds: number, separated: boolean, gpu: boolean): number {
  const samples = seconds * 44100
  const mix = (samples * 2 * 4 * 2 + samples * 2 * 2) / 1e6
  return Math.round(separated ? mix + (samples * 2 * 2 * 6) / 1e6 + (desktop ? 2400 : gpu ? 2200 : isMobile() ? 950 : 2500) : mix + 500)
}

/** Seconds of processing per second of audio, measured on this device in earlier runs. */
const SPEED = 'dorello-speed'
type Kind = 'native' | 'webgpu' | 'wasm' | 'analysis'
export const speeds = (): Partial<Record<Kind, number>> => { try { return JSON.parse(localStorage.getItem(SPEED) ?? '{}') } catch { return {} } }
export function recordSpeed(k: Kind, v: number) { try { localStorage.setItem(SPEED, JSON.stringify({ ...speeds(), [k]: v })) } catch { /* private mode */ } }

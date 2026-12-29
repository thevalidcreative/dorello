import type { ModelSpec } from '../engine/models/registry'

/** Versioned model storage in the Cache API. The key contains the SHA-256, so a new build never reuses an old file. */
const CACHE = 'dorelo-models-v1' // early name, kept so nobody downloads the model twice
const key = (m: ModelSpec) => `https://models.dorelo.invalid/${m.id}/${m.sha256}`

const open = () => (typeof caches === 'undefined' ? Promise.resolve(null) : caches.open(CACHE).catch(() => null))

export async function isCached(m: ModelSpec): Promise<boolean> {
  const c = await open()
  return !!(c && (await c.match(key(m))))
}
export async function removeModel(m: ModelSpec): Promise<void> {
  await (await open())?.delete(key(m))
}

export async function fetchModel(m: ModelSpec, onProgress: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  const c = await open()
  const hit = await c?.match(key(m))
  if (hit) {
    const buf = new Uint8Array(await hit.arrayBuffer())
    if (buf.byteLength === m.bytes) { onProgress(m.bytes, m.bytes); return buf }
    await c!.delete(key(m))
  }
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(m.url, { signal, mode: 'cors', credentials: 'omit' })
      if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`)
      const out = new Uint8Array(m.bytes)
      let n = 0
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (n + value.length > m.bytes) throw new Error('the file is larger than expected')
        out.set(value, n)
        n += value.length
        onProgress(n, m.bytes)
      }
      if (n !== m.bytes) throw new Error('the download was cut short')
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', out))].map((b) => b.toString(16).padStart(2, '0')).join('')
      if (digest !== m.sha256) throw new Error('the file failed its integrity check')
      if (c) {
        // Remove older versions of this model, then store. Running without a cache is fine when storage is full.
        for (const k of await c.keys()) if (k.url.includes(`/${m.id}/`)) await c.delete(k)
        await c.put(key(m), new Response(out, { headers: { 'Content-Length': String(n) } })).catch(() => {})
      }
      return out
    } catch (e) {
      if (signal?.aborted) throw e
      lastError = e
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt))
    }
  }
  throw new Error(`Could not download ${m.name}: ${lastError instanceof Error ? lastError.message : String(lastError)}. Check your connection and try again.`)
}

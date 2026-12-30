/** A FLAC decoder for files the browser refuses: Safari rejects those written by recent versions of FFmpeg. */
const RATES = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000]
const DEPTHS = [0, 8, 12, 0, 16, 20, 24, 32]
const FIXED = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]]

class Bits {
  /** Position in bits. */
  at: number
  constructor(readonly b: Uint8Array, byte: number) { this.at = byte * 8 }
  /** Up to 32 bits, unsigned. */
  read(n: number): number {
    let v = 0
    while (n > 0) {
      const byte = this.at >> 3
      if (byte >= this.b.length) throw new Error('The file ends too early.')
      const free = 8 - (this.at & 7), take = Math.min(free, n)
      v = v * 2 ** take + ((this.b[byte] >> (free - take)) & ((1 << take) - 1))
      this.at += take; n -= take
    }
    return v
  }
  signed(n: number) { if (!n) return 0; const v = this.read(n); return v >= 2 ** (n - 1) ? v - 2 ** n : v }
  /** Zeros before the next one. */
  unary(): number {
    let n = 0
    for (;;) {
      const byte = this.at >> 3, bit = this.at & 7
      if (byte >= this.b.length) throw new Error('The file ends too early.')
      const rest = (this.b[byte] << bit) & 0xff
      if (rest) { const z = Math.clz32(rest) - 24; this.at += z + 1; return n + z }
      n += 8 - bit; this.at += 8 - bit
    }
  }
}

function subframe(r: Bits, out: Float64Array, n: number, bits: number) {
  r.read(1)
  const type = r.read(6), wasted = r.read(1) ? r.unary() + 1 : 0
  bits -= wasted
  if (type === 0) out.fill(r.signed(bits), 0, n)
  else if (type === 1) for (let i = 0; i < n; i++) out[i] = r.signed(bits)
  else {
    const lpc = type >= 32, order = lpc ? type - 31 : type - 8
    if (order < 0 || (!lpc && order > 4) || order > n) throw new Error('Damaged FLAC data.')
    for (let i = 0; i < order; i++) out[i] = r.signed(bits)
    let c = FIXED[lpc ? 0 : order], scale = 1
    if (lpc) {
      const precision = r.read(4) + 1
      scale = 2 ** -Math.max(0, r.signed(5))
      c = Array.from({ length: order }, () => r.signed(precision))
    }
    const wide = r.read(2) === 1 ? 5 : 4, parts = r.read(4), size = n >> parts
    for (let p = 0, i = order; p < 1 << parts; p++) {
      const k = r.read(wide), end = (p + 1) * size
      if (k === (1 << wide) - 1) { const raw = r.read(5); for (; i < end; i++) out[i] = r.signed(raw) }
      else { const m = 2 ** k; for (; i < end; i++) { const v = r.unary() * m + r.read(k); out[i] = v % 2 ? -(v + 1) / 2 : v / 2 } }
    }
    // Sums stay below 2^53, so they are exact in doubles.
    for (let i = order; i < n; i++) { let s = 0; for (let j = 0; j < order; j++) s += c[j] * out[i - 1 - j]; out[i] += Math.floor(s * scale) }
  }
  if (wasted) { const m = 2 ** wasted; for (let i = 0; i < n; i++) out[i] *= m }
}

/** Returns null for anything that is not FLAC. Only the first two channels are kept. */
export async function readFlac(bytes: ArrayBuffer): Promise<{ rate: number; channels: Float32Array<ArrayBuffer>[] } | null> {
  const b = new Uint8Array(bytes)
  let p = 0
  // Some taggers put an ID3 block in front.
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) p = 10 + ((b[6] & 127) << 21) + ((b[7] & 127) << 14) + ((b[8] & 127) << 7) + (b[9] & 127)
  if (b[p] !== 0x66 || b[p + 1] !== 0x4c || b[p + 2] !== 0x61 || b[p + 3] !== 0x43) return null
  p += 4
  let rate = 0, count = 0, depth = 0, total = 0
  for (let last = false; !last;) {
    if (p + 4 > b.length) return null
    last = b[p] >= 128
    const size = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]
    if ((b[p] & 127) === 0) { const r = new Bits(b, p + 14); rate = r.read(20); count = r.read(3) + 1; depth = r.read(5) + 1; total = r.read(4) * 2 ** 32 + r.read(32) }
    p += 4 + size
  }
  if (!rate) return null
  let room = total && total < 2 ** 30 ? total : rate * 300, length = 0
  let channels = Array.from({ length: Math.min(2, count) }, () => new Float32Array(room))
  const work: Float64Array[] = []
  let rest = performance.now()
  while (p + 10 < b.length) {
    if (b[p] !== 0xff || (b[p + 1] & 0xfc) !== 0xf8) { p++; continue }
    const start = p
    try {
      const r = new Bits(b, p + 2)
      const sizeCode = r.read(4), rateCode = r.read(4), layout = r.read(4), depthCode = r.read(3)
      if (r.read(1) || !sizeCode || rateCode === 15 || layout > 10 || depthCode === 3) throw new Error('Not a frame.')
      let more = r.read(8)
      for (more = more >= 0xc0 ? Math.clz32(~(more << 24)) - 1 : 0; more > 0; more--) r.read(8)
      const n = sizeCode === 1 ? 192 : sizeCode < 6 ? 576 << (sizeCode - 2) : sizeCode === 6 ? r.read(8) + 1 : sizeCode === 7 ? r.read(16) + 1 : 256 << (sizeCode - 8)
      const fr = rateCode === 12 ? r.read(8) * 1000 : rateCode === 13 ? r.read(16) : rateCode === 14 ? r.read(16) * 10 : RATES[rateCode]
      if (fr && fr !== rate) throw new Error('Not a frame.')
      r.read(8)
      const bits = DEPTHS[depthCode] || depth, chans = layout < 8 ? layout + 1 : 2
      if (chans !== count) throw new Error('Not a frame.')
      for (let c = 0; c < chans; c++) {
        if (!work[c] || work[c].length < n) work[c] = new Float64Array(Math.max(n, 4608))
        // The difference channel has one bit more.
        subframe(r, work[c], n, bits + ((layout === 8 || layout === 10) && c === 1 ? 1 : layout === 9 && c === 0 ? 1 : 0))
      }
      const [x, y] = work
      if (layout === 8) for (let i = 0; i < n; i++) y[i] = x[i] - y[i]
      else if (layout === 9) for (let i = 0; i < n; i++) x[i] += y[i]
      else if (layout === 10) for (let i = 0; i < n; i++) { const s = y[i], m = x[i] * 2 + (Math.abs(s) % 2); x[i] = (m + s) / 2; y[i] = (m - s) / 2 }
      if (length + n > room) { room = Math.max(room * 2, length + n); channels = channels.map((o) => { const w = new Float32Array(room); w.set(o); return w }) }
      const scale = 2 ** (1 - bits)
      channels.forEach((o, c) => { const w = work[c]; for (let i = 0; i < n; i++) o[length + i] = w[i] * scale })
      length += n
      p = Math.ceil(r.at / 8) + 2
    } catch { p = start + 1 }
    if (performance.now() - rest > 50) { await new Promise((r) => setTimeout(r)); rest = performance.now() }
  }
  return length ? { rate, channels: channels.map((o) => o.subarray(0, length)) } : null
}

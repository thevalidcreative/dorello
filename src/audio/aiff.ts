/** Uncompressed AIFF and AIFF-C, which Chrome and Firefox cannot open. Returns null for anything else. */
export function readAiff(bytes: ArrayBuffer): { rate: number; channels: Float32Array<ArrayBuffer>[] } | null {
  const v = new DataView(bytes), id = (p: number) => String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3))
  if (bytes.byteLength < 54 || id(0) !== 'FORM' || (id(8) !== 'AIFF' && id(8) !== 'AIFC')) return null
  let n = 0, bits = 0, rate = 0, little = false, start = 0, end = 0
  for (let p = 12; p + 8 <= bytes.byteLength;) {
    const size = v.getUint32(p + 4), at = p + 8
    if (id(p) === 'COMM' && at + 18 <= bytes.byteLength) {
      n = v.getUint16(at); bits = v.getUint16(at + 6)
      // The rate is an 80-bit float.
      rate = v.getUint32(at + 10) * 2 ** ((v.getUint16(at + 8) & 0x7fff) - 16383 - 31)
      const kind = size >= 22 ? id(at + 18) : 'NONE'
      if (kind === 'sowt') little = true
      else if (kind !== 'NONE' && kind !== 'twos') return null
    } else if (id(p) === 'SSND') { start = at + 8 + v.getUint32(at); end = Math.min(at + size, bytes.byteLength) }
    p = at + size + (size & 1)
  }
  const step = Math.ceil(bits / 8)
  if (!n || !start || step < 1 || step > 4 || !(rate >= 3000 && rate <= 768000)) return null
  const frames = Math.floor((end - start) / (step * n))
  if (frames < 1) return null
  const channels = Array.from({ length: n }, () => new Float32Array(frames)), scale = 2 ** (step * 8 - 1)
  for (let i = 0, p = start; i < frames; i++) for (let c = 0; c < n; c++, p += step) {
    const x = step === 1 ? v.getInt8(p) : step === 2 ? v.getInt16(p, little) : step === 4 ? v.getInt32(p, little)
      : little ? (v.getInt8(p + 2) << 16) | v.getUint16(p, true) : (v.getInt8(p) << 16) | v.getUint16(p + 1)
    channels[c][i] = x / scale
  }
  return { rate, channels }
}

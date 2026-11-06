/** Generate the UUID-v4 idempotency key required by the reset RPC on HTTP LAN pages too. */
export interface RandomSource {
  randomUUID?: () => string
  getRandomValues?: (values: Uint8Array) => Uint8Array
}

/** Prefer randomUUID, then build a valid v4 UUID from getRandomValues (available outside secure contexts). */
export function requestId(source: RandomSource | undefined = globalThis.crypto as unknown as RandomSource): string {
  if (typeof source?.randomUUID === 'function') return source.randomUUID()
  if (typeof source?.getRandomValues !== 'function') throw new Error('当前浏览器不支持安全随机数，请使用 HTTPS 或 localhost 打开')
  const bytes = new Uint8Array(16)
  source.getRandomValues(bytes)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

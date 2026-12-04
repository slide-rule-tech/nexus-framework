// Byte / base64 helpers for the default Convex runtime, which has no Node
// `Buffer`. Everything here is Web-standard (`TextEncoder`, `atob`, `btoa`).

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

export function utf8ByteLength(value: string): number {
  return encoder.encode(value).length
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

export function base64ToBytes(b64: string): Uint8Array {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** `Buffer.from(text).toString('base64')` */
export function utf8ToBase64(text: string): string {
  return bytesToBase64(encoder.encode(text))
}

/** `Buffer.from(text).toString('base64url')` */
export function utf8ToBase64Url(text: string): string {
  return bytesToBase64Url(encoder.encode(text))
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** `Buffer.from(b64, 'base64').toString('utf-8')` — accepts base64 or base64url. */
export function base64ToUtf8(b64: string): string {
  return decoder.decode(base64ToBytes(b64))
}

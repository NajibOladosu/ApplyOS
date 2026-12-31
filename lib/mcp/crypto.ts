import 'server-only'
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'

/** Each use gets its own key, so data sealed for one purpose never opens for another. */
type Purpose = 'supabase-session' | 'authorization-request' | 'consent'

function keyFor(purpose: Purpose): Buffer {
  const encoded = process.env.AI_CONNECTION_ENCRYPTION_KEY
  const root = encoded ? Buffer.from(encoded, 'base64') : Buffer.alloc(0)
  if (root.length !== 32) throw new Error('AI_CONNECTION_ENCRYPTION_KEY is not configured')
  return Buffer.from(hkdfSync('sha256', root, 'applyos-mcp', purpose, 32))
}

/** `context` must be the same when opening, which ties the data to its owner. */
export function seal(purpose: Purpose, value: unknown, context: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFor(purpose), iv).setAAD(Buffer.from(context))
  const sealed = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url')}`
}

/** Returns null for anything that was altered, damaged or sealed for something else. */
export function open<T>(purpose: Purpose, value: string, context: string): T | null {
  const key = keyFor(purpose)
  try {
    if (!value.startsWith('v1.')) return null
    const bytes = Buffer.from(value.slice(3), 'base64url')
    if (bytes.length < 29) return null
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 })
      .setAAD(Buffer.from(context)).setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')) as T
  } catch {
    return null
  }
}

export const sign = (purpose: Purpose, value: string) => createHmac('sha256', keyFor(purpose)).update(value).digest('base64url')

export function verifySignature(purpose: Purpose, value: string, signature: string): boolean {
  const expected = Buffer.from(sign(purpose, value))
  const given = Buffer.from(signature)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/** 256 random bits. The prefix lets secret scanners and people recognise a leaked value. */
export const newSecret = (prefix: 'aos_code' | 'aos_at' | 'aos_rt') => `${prefix}_${randomBytes(32).toString('base64url')}`
export const newClientId = () => `mcp_${randomBytes(16).toString('base64url')}`
export const newRequestId = () => randomBytes(16).toString('base64url')

/** Secrets have full entropy, so a plain hash is enough to store them safely. */
export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex')
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

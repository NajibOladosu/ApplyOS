import 'server-only'
import { NextResponse, type NextRequest } from 'next/server'
import { publicOrigin } from './origin'

/** OAuth endpoints and metadata carry no cookies, so any website may read their answers. */
export const PUBLIC_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Retry-After, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
}
const PRIVATE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

export const preflight = () => new NextResponse(null, { status: 204, headers: PUBLIC_CORS })

export const publicJson = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { ...PUBLIC_CORS, ...PRIVATE, ...headers } })

export const metadataJson = (body: unknown) => publicJson(body, 200, { 'Cache-Control': 'public, max-age=300', Pragma: '' })

export const oauthError = (error: string, description: string, status = 400) =>
  publicJson({ error, error_description: description }, status)

/** Logs the kind of failure only. Messages and requests can contain tokens. */
export function logFailure(where: string, error: unknown): void {
  const known = error instanceof Error && error.name === 'StoreError'
  console.error(`[mcp] ${where} failed: ${known ? error.message : error instanceof Error ? error.name : 'unknown error'}`)
}

/** Reads at most `limit` bytes, whatever Content-Length says. Returns null if there is more. */
export async function readText(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > limit) return null
  if (!request.body) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export const mediaType = (request: Request) => (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()

/** A repeated OAuth parameter is an error (RFC 6749, section 3.1), because two readers could pick different values. */
export function singleParams(params: URLSearchParams): Map<string, string> | null {
  const result = new Map<string, string>()
  for (const [name, value] of params) {
    if (result.has(name)) return null
    if (value) result.set(name, value)
  }
  return result
}

/** For cookie-authenticated changes: only pages of this app may ask for them. */
export function isSameOrigin(request: NextRequest): boolean {
  const site = request.headers.get('sec-fetch-site')
  return request.headers.get('origin') === publicOrigin() && (site === null || site === 'same-origin')
}

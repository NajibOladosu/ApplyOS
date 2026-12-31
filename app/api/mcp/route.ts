import type { NextRequest } from 'next/server'
import { rateLimitMiddleware } from '@/lib/middleware/rate-limit'
import { SavedDrafts } from '@/lib/mcp/drafts'
import { logFailure, preflight, PUBLIC_CORS, publicJson, readText } from '@/lib/mcp/http'
import { mcpResource, publicOrigin, resourceMetadataUrl } from '@/lib/mcp/origin'
import { covers, scopeFor, type AccessLevel } from '@/lib/mcp/scopes'
import { GrantSessions } from '@/lib/mcp/sessions'
import { authenticate, type Grant } from '@/lib/mcp/store'
import { ApplyOSError } from '@/mcp/src/errors'
import { accessNeeded, MAX_HOSTED_BODY_BYTES, serveHosted } from '@/mcp/src/hosted'

export const dynamic = 'force-dynamic'
/** Tailoring and document analysis can take minutes. */
export const maxDuration = 300
export const OPTIONS = preflight

/** The tools' own API routes have stricter limits of their own. */
const LIMIT = { maxRequests: 300, windowMs: 15 * 60 * 1000, message: 'Too many MCP requests. Try again later.' }
/** Slows down floods. Hosted clients make their first request for many users from a few addresses. */
const FAILURE_LIMIT = { maxRequests: 1000, windowMs: 15 * 60 * 1000, message: 'Too many unauthenticated requests. Try again later.' }

const rpcError = (status: number, code: number, message: string, headers: Record<string, string> = {}) =>
  publicJson({ jsonrpc: '2.0', id: null, error: { code, message } }, status, headers)

function challenge(status: 401 | 403, scope: string, error?: 'invalid_token' | 'insufficient_scope') {
  const parts = [
    ...(error ? [`error="${error}"`] : []), `resource_metadata="${resourceMetadataUrl()}"`, `scope="${scope}"`,
  ]
  const message = status === 403 ? 'This connection does not allow that tool. Connect ApplyOS again with more access.' : 'Connect ApplyOS to continue.'
  return rpcError(status, -32001, message, { 'WWW-Authenticate': `Bearer ${parts.join(', ')}` })
}

/** Browsers always send Origin. Pages other than known MCP clients have no business here. */
function originAllowed(origin: string | null): boolean {
  if (origin === null) return true
  if ([publicOrigin(), 'https://claude.ai', 'https://claude.com', 'https://chatgpt.com', 'https://vscode.dev', 'https://insiders.vscode.dev'].includes(origin)) return true
  return /^(http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?|vscode-webview:\/\/[\w-]+)$/.test(origin)
}

/** Tokens in URLs end up in logs, so only the header counts. */
const bearerToken = (request: Request) => /^Bearer +([\w-]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]

async function unauthenticated(request: NextRequest, error?: 'invalid_token') {
  return await rateLimitMiddleware(request, FAILURE_LIMIT) ?? challenge(401, scopeFor('full'), error)
}

/** The hosted MCP server: Streamable HTTP, without sessions, so any instance can answer any request. */
export async function POST(request: NextRequest) {
  try {
    if (request.headers.get('host') !== new URL(publicOrigin()).host) return rpcError(421, -32000, `Use ${mcpResource()}.`)
    if (!originAllowed(request.headers.get('origin'))) return rpcError(403, -32000, 'This website may not use the ApplyOS MCP server.')

    const token = bearerToken(request)
    if (!token) return await unauthenticated(request)
    const grant = await authenticate(token, mcpResource())
    if (!grant) return await unauthenticated(request, 'invalid_token')
    return await rateLimitMiddleware(request, LIMIT, async () => grant.userId) ?? await answer(request, grant)
  } catch (error) {
    logFailure('request', error)
    return rpcError(503, -32603, 'ApplyOS is unavailable. Try again shortly.')
  }
}

async function answer(request: NextRequest, grant: Grant) {
  const text = await readText(request, MAX_HOSTED_BODY_BYTES)
  if (text === null) return rpcError(413, -32000, 'The request is larger than 4 MB.')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return rpcError(400, -32700, 'Parse error: Invalid JSON')
  }

  const sessions = new GrantSessions(grant)
  const needed: AccessLevel | null = accessNeeded(body)
  if (needed && !covers(grant.access, needed)) return challenge(403, scopeFor(needed), 'insufficient_scope')
  if (needed) {
    try {
      await sessions.current()
    } catch (error) {
      // An HTTP 401 makes the client offer to reconnect. A tool error would not.
      if (error instanceof ApplyOSError && error.code === 'AUTH_REQUIRED') return challenge(401, scopeFor('full'), 'invalid_token')
      // The tool will try again and report anything temporary in its result.
    }
  }

  const response = await serveHosted({
    request, body, access: grant.access, appUrl: publicOrigin(), sessions, drafts: new SavedDrafts(sessions),
  })
  for (const [name, value] of Object.entries(PUBLIC_CORS)) response.headers.set(name, value)
  return response
}

/** No sessions means no stream to open and nothing to delete. */
const notAllowed = () => rpcError(405, -32000, 'Method not allowed. Send POST requests.', { Allow: 'POST, OPTIONS' })
export const GET = notAllowed
export const DELETE = notAllowed

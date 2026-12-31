import { after, type NextRequest } from 'next/server'
import { rateLimitMiddleware } from '@/lib/middleware/rate-limit'
import { logFailure, mediaType, oauthError, preflight, publicJson, readText } from '@/lib/mcp/http'
import { isAllowedRedirect } from '@/lib/mcp/redirects'
import { scopeFor } from '@/lib/mcp/scopes'
import { cleanUp, registerClient } from '@/lib/mcp/store'

export const dynamic = 'force-dynamic'
export const OPTIONS = preflight

const MAX_BODY_BYTES = 16 * 1024
/** Hosted clients register many users from a few addresses. */
const LIMIT = { maxRequests: 100, windowMs: 15 * 60 * 1000, message: 'Too many registrations. Try again later.' }

/** Control, zero-width and direction characters could disguise a name on the consent page. */
function cleanName(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.normalize('NFKC').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80).trim()
}

/** Dynamic client registration (RFC 7591). Registering grants nothing: every user still has to approve the app. */
export async function POST(request: NextRequest) {
  const limited = await rateLimitMiddleware(request, LIMIT)
  if (limited) return limited
  if (mediaType(request) !== 'application/json') return oauthError('invalid_client_metadata', 'Send application/json.')

  const text = await readText(request, MAX_BODY_BYTES)
  let body: { redirect_uris?: unknown; client_name?: unknown } | null = null
  try {
    body = JSON.parse(text ?? '')
  } catch { /* handled below */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return oauthError('invalid_client_metadata', 'The body must be a small JSON object.')

  // The response lists what was registered, so a client can tell which of its addresses were left out.
  const redirectUris = Array.isArray(body.redirect_uris) ? [...new Set(body.redirect_uris.filter(isAllowedRedirect))].slice(0, 10) : []
  if (redirectUris.length === 0) {
    return oauthError('invalid_redirect_uri', 'Use a callback on this computer (http://localhost or http://127.0.0.1) or that of a supported MCP client.')
  }

  try {
    const client = await registerClient(cleanName(body.client_name) || 'Unnamed app', redirectUris)
    after(() => cleanUp().catch((error) => logFailure('cleanup', error)))
    return publicJson({
      client_id: client.id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: scopeFor('full'),
    }, 201)
  } catch (error) {
    logFailure('registration', error)
    return oauthError('server_error', 'Registration is unavailable. Try again shortly.', 503)
  }
}

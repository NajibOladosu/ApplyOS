import type { NextRequest } from 'next/server'
import { rateLimitMiddleware } from '@/lib/middleware/rate-limit'
import { logFailure, mediaType, oauthError, preflight, publicJson, readText, singleParams } from '@/lib/mcp/http'
import { endSession } from '@/lib/mcp/sessions'
import { revokeByToken } from '@/lib/mcp/store'

export const dynamic = 'force-dynamic'
export const OPTIONS = preflight

const LIMIT = { maxRequests: 300, windowMs: 15 * 60 * 1000, message: 'Too many requests. Try again later.' }

/** Token revocation (RFC 7009). Revoking either token ends the whole connection. */
export async function POST(request: NextRequest) {
  const limited = await rateLimitMiddleware(request, LIMIT)
  if (limited) return limited
  if (mediaType(request) !== 'application/x-www-form-urlencoded') return oauthError('invalid_request', 'Send application/x-www-form-urlencoded.')
  const text = await readText(request, 16 * 1024)
  const params = text === null ? null : singleParams(new URLSearchParams(text))
  const token = params?.get('token')
  const clientId = params?.get('client_id')
  if (!token || !clientId) return oauthError('invalid_request', 'token and client_id are required.')

  try {
    await endSession(await revokeByToken(token, clientId))
    // Unknown tokens get the same answer, so this cannot be used to test them.
    return publicJson({})
  } catch (error) {
    logFailure('revocation', error)
    return oauthError('server_error', 'Revocation is unavailable. Try again shortly.', 503)
  }
}

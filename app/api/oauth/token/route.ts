import type { NextRequest } from 'next/server'
import { rateLimitMiddleware } from '@/lib/middleware/rate-limit'
import { pkceChallenge } from '@/lib/mcp/crypto'
import { logFailure, mediaType, oauthError, preflight, publicJson, readText, singleParams } from '@/lib/mcp/http'
import { mcpResource } from '@/lib/mcp/origin'
import { scopeFor } from '@/lib/mcp/scopes'
import { endSession, startSession } from '@/lib/mcp/sessions'
import { ACCESS_TTL_SECONDS, createGrant, findClient, redeemCode, rotateTokens, type Tokens } from '@/lib/mcp/store'

export const dynamic = 'force-dynamic'
export const maxDuration = 60
export const OPTIONS = preflight

const MAX_BODY_BYTES = 16 * 1024
/** Hosted clients exchange tokens for many users from a few addresses. */
const LIMIT = { maxRequests: 600, windowMs: 15 * 60 * 1000, message: 'Too many token requests. Try again later.' }

const deadGrant = (what: string) => oauthError('invalid_grant', `The ${what} is invalid, expired or already used. Connect ApplyOS again.`)

const tokenResponse = (tokens: Tokens) => publicJson({
  access_token: tokens.accessToken,
  token_type: 'Bearer',
  expires_in: ACCESS_TTL_SECONDS,
  refresh_token: tokens.refreshToken,
  scope: scopeFor(tokens.access),
})

export async function POST(request: NextRequest) {
  const limited = await rateLimitMiddleware(request, LIMIT)
  if (limited) return limited
  if (mediaType(request) !== 'application/x-www-form-urlencoded') return oauthError('invalid_request', 'Send application/x-www-form-urlencoded.')
  const text = await readText(request, MAX_BODY_BYTES)
  const params = text === null ? null : singleParams(new URLSearchParams(text))
  if (!params) return oauthError('invalid_request', 'The request is too large or repeats a parameter.')

  try {
    const client = await findClient(params.get('client_id') ?? '')
    if (!client) return oauthError('invalid_client', 'This client is not registered. Register it again.', 401)
    const resource = params.get('resource') ?? mcpResource()
    if (resource !== mcpResource()) return oauthError('invalid_target', `The resource must be ${mcpResource()}.`)

    switch (params.get('grant_type')) {
      case 'authorization_code': return await exchangeCode(client.id, resource, params)
      case 'refresh_token': return await refresh(client.id, resource, params)
      default: return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.')
    }
  } catch (error) {
    logFailure('token request', error)
    return oauthError('server_error', 'Sign-in is unavailable. Try again shortly.', 503)
  }
}

async function exchangeCode(clientId: string, resource: string, params: Map<string, string>) {
  const code = params.get('code')
  const verifier = params.get('code_verifier') ?? ''
  const redirectUri = params.get('redirect_uri')
  if (!code || !redirectUri || !/^[\w.~-]{43,128}$/.test(verifier)) {
    return oauthError('invalid_request', 'code, redirect_uri and a valid code_verifier are required.')
  }

  const approval = await redeemCode({ code, clientId, redirectUri, resource, challenge: pkceChallenge(verifier) })
  if (!approval) return deadGrant('authorization code')
  const session = await startSession(approval.userId)
  if (!session) return deadGrant('ApplyOS account')

  let grant: Awaited<ReturnType<typeof createGrant>>
  try {
    grant = await createGrant(code, approval.userId, approval.access, session)
  } catch (error) {
    await endSession({ session })
    throw error
  }
  await Promise.all(grant.removed.map(endSession))
  if (!grant.tokens) {
    await endSession({ session })
    return deadGrant('authorization code')
  }
  return tokenResponse(grant.tokens)
}

async function refresh(clientId: string, resource: string, params: Map<string, string>) {
  const refreshToken = params.get('refresh_token')
  if (!refreshToken) return oauthError('invalid_request', 'refresh_token is required.')
  const { tokens, replayed } = await rotateTokens(refreshToken, clientId, resource)
  await endSession(replayed)
  return tokens ? tokenResponse(tokens) : deadGrant('refresh token')
}

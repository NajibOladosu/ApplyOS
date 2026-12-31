import 'server-only'
import { newRequestId, open, seal, sign, verifySignature } from './crypto'
import { singleParams } from './http'
import { mcpResource, publicOrigin } from './origin'
import { matchesRegistered } from './redirects'
import { accessFromScope, type AccessLevel } from './scopes'
import { findClient } from './store'

/**
 * An app's request to connect, between /oauth/authorize and the user's answer.
 * It waits in an encrypted cookie, so signing in on the way neither puts it in
 * a URL nor needs a database row for every visitor.
 */
export interface AuthorizationRequest {
  id: string
  clientId: string
  redirectUri: string
  state: string | null
  codeChallenge: string
  access: AccessLevel
  /** Milliseconds. */
  expiresAt: number
}

export const REQUEST_TTL_SECONDS = 30 * 60
const MAX_COOKIE_LENGTH = 3900

export const requestCookie = (id: string) => `aos_connect_${id}`
export const isRequestId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{22}$/.test(value)

/** Adds the answer to the app's callback. `iss` lets it notice a mix-up between servers (RFC 9207). */
export function callbackUrl(request: Pick<AuthorizationRequest, 'redirectUri' | 'state'>, answer: Record<string, string>): string {
  const query = new URLSearchParams({ ...answer, ...(request.state === null ? {} : { state: request.state }), iss: publicOrigin() })
  return `${request.redirectUri}?${query}`
}

export type ParsedRequest =
  | { kind: 'ok'; request: AuthorizationRequest; sealed: string }
  /** The callback is trustworthy, so the app hears about its mistake. */
  | { kind: 'callback'; url: string }
  /** The callback cannot be trusted, so only the user hears about it. */
  | { kind: 'problem'; problem: 'client' | 'redirect' | 'request' }

export async function parseAuthorizationRequest(search: URLSearchParams): Promise<ParsedRequest> {
  const params = singleParams(search)
  if (!params) return { kind: 'problem', problem: 'request' }

  const client = await findClient(params.get('client_id') ?? '')
  if (!client) return { kind: 'problem', problem: 'client' }
  const redirectUri = params.get('redirect_uri') ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : '')
  if (!matchesRegistered(redirectUri, client.redirectUris)) return { kind: 'problem', problem: 'redirect' }

  const state = params.get('state') ?? null
  const fail = (error: string, description: string): ParsedRequest =>
    ({ kind: 'callback', url: callbackUrl({ redirectUri, state }, { error, error_description: description }) })
  if (state !== null && state.length > 2048) return { kind: 'problem', problem: 'request' }
  if (params.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported.')
  if (params.get('code_challenge_method') !== 'S256') return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required.')
  const codeChallenge = params.get('code_challenge') ?? ''
  if (!/^[\w-]{43}$/.test(codeChallenge)) return fail('invalid_request', 'code_challenge must be a base64url SHA-256 hash.')
  // Older clients leave this out. There is only one resource, and the token is bound to it either way.
  const resource = params.get('resource')
  if (resource !== undefined && resource !== mcpResource()) return fail('invalid_target', `The resource must be ${mcpResource()}.`)
  const access = accessFromScope(params.get('scope') ?? null)
  if (!access) return fail('invalid_scope', 'The request contains an unknown scope.')

  const request: AuthorizationRequest = {
    id: newRequestId(), clientId: client.id, redirectUri, state, codeChallenge, access,
    expiresAt: Date.now() + REQUEST_TTL_SECONDS * 1000,
  }
  const sealed = seal('authorization-request', request, request.id)
  if (sealed.length > MAX_COOKIE_LENGTH) return { kind: 'problem', problem: 'request' }
  return { kind: 'ok', request, sealed }
}

export function openRequest(id: string, sealed: string | undefined): AuthorizationRequest | null {
  const request = sealed ? open<AuthorizationRequest>('authorization-request', sealed, id) : null
  return request && request.id === id && request.expiresAt > Date.now() ? request : null
}

/** Ties the consent page to the account it was shown to, in case the browser signs in as someone else before the answer. */
export const consentToken = (requestId: string, userId: string) => sign('consent', `${requestId}:${userId}`)
export const isConsentToken = (requestId: string, userId: string, token: string) =>
  verifySignature('consent', `${requestId}:${userId}`, token)

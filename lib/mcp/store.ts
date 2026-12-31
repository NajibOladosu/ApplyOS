import 'server-only'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import type { AccessLevel } from './scopes'
import { hashSecret, newClientId, newSecret, open, seal } from './crypto'

/**
 * Service-role access to the tables of migration 038 and nothing else. Data
 * that MCP tools read or write never passes through here.
 */

export const CODE_TTL_SECONDS = 120
export const ACCESS_TTL_SECONDS = 60 * 60
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60
const GRANT_TTL_SECONDS = 180 * 24 * 60 * 60
const MAX_GRANTS_PER_USER = 20

export interface Client { id: string; name: string; redirectUris: string[] }

/** The user's Supabase session that belongs to one connection. It never leaves the server. */
export interface StoredSession {
  accessToken: string
  refreshToken: string
  /** Unix seconds. */
  expiresAt: number
  email: string | null
}

export interface Grant {
  id: string
  userId: string
  access: AccessLevel
  session: StoredSession | null
  sessionVersion: number
}

export interface Tokens { accessToken: string; refreshToken: string; access: AccessLevel }
/** A connection that was just deleted, with what is needed to end its session. */
export interface EndedGrant { session: StoredSession | null }

/** Carries only the database's error code. Messages could contain values. */
export class StoreError extends Error {
  constructor(operation: string, code: string | undefined) {
    super(`MCP store: ${operation} failed (${code || 'unknown'})`)
    this.name = 'StoreError'
  }
}

export function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
}

type Result = { data: unknown; error: { code?: string } | null }

async function run<T>(operation: string, query: PromiseLike<Result>): Promise<T> {
  const { data, error } = await query
  if (error) throw new StoreError(operation, error.code)
  return data as T
}

const rpc = <T>(name: string, args: Record<string, unknown> = {}) => run<T>(name, serviceClient().rpc(name, args))
const after = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString()
const sessionContext = (grantId: string, userId: string) => `${grantId}:${userId}`

const sealSession = (grantId: string, userId: string, session: StoredSession) =>
  seal('supabase-session', session, sessionContext(grantId, userId))
const openSession = (grantId: string, userId: string, sealed: string) =>
  open<StoredSession>('supabase-session', sealed, sessionContext(grantId, userId))

export async function registerClient(name: string, redirectUris: string[]): Promise<Client> {
  const id = newClientId()
  await run('register', serviceClient().from('mcp_clients').insert({ id, name, redirect_uris: redirectUris }))
  return { id, name, redirectUris }
}

export async function findClient(id: string): Promise<Client | null> {
  if (!/^mcp_[\w-]{22}$/.test(id)) return null
  const row = await run<{ id: string; name: string; redirect_uris: string[] } | null>(
    'client', serviceClient().from('mcp_clients').select('id,name,redirect_uris').eq('id', id).maybeSingle(),
  )
  return row && { id: row.id, name: row.name, redirectUris: row.redirect_uris }
}

export interface Approval {
  clientId: string
  userId: string
  redirectUri: string
  codeChallenge: string
  access: AccessLevel
  resource: string
}

export async function createCode(approval: Approval): Promise<string> {
  const code = newSecret('aos_code')
  await run('touch client', serviceClient().from('mcp_clients').update({ last_used_at: new Date().toISOString() }).eq('id', approval.clientId))
  await run('code', serviceClient().from('mcp_codes').insert({
    code_hash: hashSecret(code), client_id: approval.clientId, user_id: approval.userId, redirect_uri: approval.redirectUri,
    code_challenge: approval.codeChallenge, access: approval.access, resource: approval.resource, expires_at: after(CODE_TTL_SECONDS),
  }))
  return code
}

export async function redeemCode(input: {
  code: string; clientId: string; redirectUri: string; resource: string; challenge: string
}): Promise<{ userId: string; access: AccessLevel } | null> {
  const [row] = await rpc<Array<{ outcome: string; user_id: string; access: AccessLevel }>>('mcp_redeem_code', {
    p_code_hash: hashSecret(input.code), p_client_id: input.clientId, p_redirect_uri: input.redirectUri,
    p_resource: input.resource, p_challenge: input.challenge,
  })
  return row?.outcome === 'ok' ? { userId: row.user_id, access: row.access } : null
}

type GrantRow = { outcome: string; grant_id: string; user_id: string; encrypted_session: string | null }
const ended = (row: GrantRow): EndedGrant => ({
  session: row.encrypted_session ? openSession(row.grant_id, row.user_id, row.encrypted_session) : null,
})

/** Returns null tokens if the code was used twice while its first exchange was still running. */
export async function createGrant(
  code: string, userId: string, access: AccessLevel, session: StoredSession,
): Promise<{ tokens: Tokens | null; removed: EndedGrant[] }> {
  const id = randomUUID()
  const accessToken = newSecret('aos_at')
  const refreshToken = newSecret('aos_rt')
  const rows = await rpc<GrantRow[]>('mcp_create_grant', {
    p_code_hash: hashSecret(code), p_grant_id: id, p_encrypted_session: sealSession(id, userId, session),
    p_expires_at: after(GRANT_TTL_SECONDS),
    p_access_hash: hashSecret(accessToken), p_access_expires_at: after(ACCESS_TTL_SECONDS),
    p_refresh_hash: hashSecret(refreshToken), p_refresh_expires_at: after(REFRESH_TTL_SECONDS),
    p_max_grants: MAX_GRANTS_PER_USER,
  })
  return {
    tokens: rows.some((row) => row.outcome === 'created') ? { accessToken, refreshToken, access } : null,
    removed: rows.filter((row) => row.outcome === 'removed').map(ended),
  }
}

export async function rotateTokens(
  refreshToken: string, clientId: string, resource: string,
): Promise<{ tokens: Tokens | null; replayed: EndedGrant | null }> {
  const next = { accessToken: newSecret('aos_at'), refreshToken: newSecret('aos_rt') }
  const [row] = await rpc<Array<GrantRow & { access: AccessLevel }>>('mcp_rotate_tokens', {
    p_refresh_hash: hashSecret(refreshToken), p_client_id: clientId, p_resource: resource,
    p_access_hash: hashSecret(next.accessToken), p_access_expires_at: after(ACCESS_TTL_SECONDS),
    p_new_refresh_hash: hashSecret(next.refreshToken), p_refresh_expires_at: after(REFRESH_TTL_SECONDS),
  })
  return {
    tokens: row?.outcome === 'ok' ? { ...next, access: row.access } : null,
    replayed: row?.outcome === 'replayed' ? ended(row) : null,
  }
}

export async function authenticate(accessToken: string, resource: string): Promise<Grant | null> {
  if (!/^aos_at_[\w-]{43}$/.test(accessToken)) return null
  const [row] = await rpc<Array<{
    grant_id: string; user_id: string; access: AccessLevel; encrypted_session: string; session_version: number
  }>>('mcp_authenticate', { p_access_hash: hashSecret(accessToken), p_resource: resource })
  return row ? {
    id: row.grant_id, userId: row.user_id, access: row.access, sessionVersion: row.session_version,
    session: openSession(row.grant_id, row.user_id, row.encrypted_session),
  } : null
}

export const claimSession = (grant: Grant) =>
  rpc<boolean>('mcp_claim_session', { p_grant_id: grant.id, p_version: grant.sessionVersion })

export async function loadSession(grant: Pick<Grant, 'id' | 'userId'>): Promise<Pick<Grant, 'session' | 'sessionVersion'> | null> {
  const row = await run<{ encrypted_session: string; session_version: number } | null>(
    'load session', serviceClient().from('mcp_grants').select('encrypted_session,session_version').eq('id', grant.id).maybeSingle(),
  )
  return row && { session: openSession(grant.id, grant.userId, row.encrypted_session), sessionVersion: row.session_version }
}

/** Returns null if the connection ended or another server saved a newer session first. */
export async function saveSession(grant: Grant, session: StoredSession): Promise<number | null> {
  const version = grant.sessionVersion + 1
  const saved = await run<unknown[]>('save session', serviceClient().from('mcp_grants').update({
    encrypted_session: sealSession(grant.id, grant.userId, session), session_version: version, session_lease_until: null,
  }).eq('id', grant.id).eq('session_version', grant.sessionVersion).select('id'))
  return saved.length > 0 ? version : null
}

export async function releaseSession(grant: Grant): Promise<void> {
  await run('release session', serviceClient().from('mcp_grants').update({ session_lease_until: null })
    .eq('id', grant.id).eq('session_version', grant.sessionVersion))
}

export interface Connection { id: string; name: string; access: AccessLevel; connectedAt: string; lastUsedAt: string }

export async function listConnections(userId: string): Promise<Connection[]> {
  const rows = await run<Array<{
    id: string; access: AccessLevel; created_at: string; last_used_at: string; mcp_clients: { name: string } | null
  }>>('list', serviceClient().from('mcp_grants').select('id,access,created_at,last_used_at,mcp_clients(name)')
    .eq('user_id', userId).gt('expires_at', new Date().toISOString()).order('last_used_at', { ascending: false }))
  return rows.map((row) => ({
    id: row.id, name: row.mcp_clients?.name ?? 'Unknown app', access: row.access, connectedAt: row.created_at, lastUsedAt: row.last_used_at,
  }))
}

/** Deleting a connection deletes its tokens too, so access ends with this call. */
export async function deleteGrant(id: string, userId: string): Promise<EndedGrant | null> {
  const [row] = await run<Array<{ encrypted_session: string }>>(
    'delete', serviceClient().from('mcp_grants').delete().eq('id', id).eq('user_id', userId).select('encrypted_session'),
  )
  return row ? { session: openSession(id, userId, row.encrypted_session) } : null
}

/** An app may end its own connection with either of its tokens. */
export async function revokeByToken(token: string, clientId: string): Promise<EndedGrant | null> {
  const row = await run<{ mcp_grants: { id: string; user_id: string; client_id: string } | null } | null>(
    'find token', serviceClient().from('mcp_tokens').select('mcp_grants(id,user_id,client_id)').eq('token_hash', hashSecret(token)).maybeSingle(),
  )
  const grant = row?.mcp_grants
  return grant && grant.client_id === clientId ? deleteGrant(grant.id, grant.user_id) : null
}

export const cleanUp = () => rpc<null>('mcp_cleanup')

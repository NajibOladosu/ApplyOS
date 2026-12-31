import 'server-only'
import { setTimeout as delay } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import type { Session, SessionSource } from '@/mcp/src/api'
import { ApplyOSError, signInRequired } from '@/mcp/src/errors'
import { publicOrigin } from './origin'
import {
  claimSession, deleteGrant, loadSession, releaseSession, saveSession, serviceClient,
  type EndedGrant, type Grant, type StoredSession,
} from './store'

const REFRESH_MARGIN_SECONDS = 90
/** Longer than another server's lease, so this one can take over if that server died. */
const WAIT_MS = 25_000
const TIMEOUT_MS = 10_000

function supabaseSettings() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseAnonKey) throw new Error('Supabase is not configured')
  return { supabaseUrl, supabaseAnonKey }
}

/**
 * Starts a Supabase session for one connection. It is separate from the user's
 * browser session, so neither can sign the other out or use up its refresh token.
 */
export async function startSession(userId: string): Promise<StoredSession | null> {
  const { supabaseUrl, supabaseAnonKey } = supabaseSettings()
  const admin = serviceClient().auth.admin
  const { data: { user }, error: lookupError } = await admin.getUserById(userId)
  failIfTemporary(lookupError)
  // Using a sign-in link would confirm an address that nobody has confirmed yet.
  if (!user?.email || !user.email_confirmed_at) return null

  // This only creates the link. Nothing is emailed.
  const link = await admin.generateLink({ type: 'magiclink', email: user.email })
  failIfTemporary(link.error)
  const token = link.data.properties?.hashed_token
  if (!token || link.data.user?.id !== userId) return null

  const anonymous = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { data: { session }, error } = await anonymous.auth.verifyOtp({ type: 'magiclink', token_hash: token })
  failIfTemporary(error)
  if (!session) return null
  const stored = {
    accessToken: session.access_token, refreshToken: session.refresh_token, email: user.email,
    expiresAt: session.expires_at ?? Math.floor(Date.now() / 1000) + session.expires_in,
  }
  if (session.user.id !== userId) {
    await endSession({ session: stored })
    return null
  }
  return stored
}

/** An outage or a rate limit says nothing about the account. */
function failIfTemporary(error: { status?: number } | null): void {
  if (error && (!error.status || error.status === 429 || error.status >= 500)) throw new Error('The sign-in service is unavailable')
}

/** Best effort: the stored copy is already gone, so nobody can use the session any more. */
export async function endSession(ended: EndedGrant | null): Promise<void> {
  if (!ended?.session) return
  const { supabaseUrl, supabaseAnonKey } = supabaseSettings()
  await fetch(`${supabaseUrl}/auth/v1/logout?scope=local`, {
    method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store',
    headers: { apikey: supabaseAnonKey, authorization: `Bearer ${ended.session.accessToken}` },
  }).then((response) => response.body?.cancel(), () => {})
}

/** Gives the tools the session of exactly one connection, for one request. */
export class GrantSessions implements SessionSource {
  private grant: Grant
  private refreshing: Promise<Session> | null = null

  constructor(grant: Grant) {
    this.grant = { ...grant }
  }

  async current(): Promise<Session> {
    const { session } = this.grant
    return session && isFresh(session) ? this.toSession(session) : this.refresh()
  }

  refresh(stale?: Session): Promise<Session> {
    this.refreshing ??= this.refreshOnce(stale?.accessToken).finally(() => { this.refreshing = null })
    return this.refreshing
  }

  private async refreshOnce(rejected: string | undefined): Promise<Session> {
    const deadline = Date.now() + WAIT_MS
    for (;;) {
      const { session } = this.grant
      if (session && isFresh(session) && session.accessToken !== rejected) return this.toSession(session)
      // The encryption key changed or the row was damaged, so only a new connection helps.
      if (!session) return this.end()
      if (await claimSession(this.grant)) return this.exchange(session)

      if (Date.now() > deadline) throw new ApplyOSError('TIMEOUT', 'ApplyOS is still refreshing this connection. Try again.')
      await delay(250)
      const latest = await loadSession(this.grant)
      if (!latest) throw signInRequired()
      this.grant = { ...this.grant, ...latest }
    }
  }

  private async exchange(session: StoredSession): Promise<Session> {
    const { supabaseUrl, supabaseAnonKey } = supabaseSettings()
    const unavailable = () => new ApplyOSError('NETWORK', 'The ApplyOS sign-in service is unavailable. Try again shortly.')
    let response: Response
    let body: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; expires_at?: unknown; user?: { id?: unknown } } | null
    try {
      response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { apikey: supabaseAnonKey, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.refreshToken }),
      })
      body = await response.json()
    } catch {
      await releaseSession(this.grant)
      throw unavailable()
    }
    if ([400, 401, 403].includes(response.status)) return this.end()
    if (!response.ok || typeof body?.access_token !== 'string' || typeof body.refresh_token !== 'string') {
      await releaseSession(this.grant)
      throw unavailable()
    }
    if (body.user?.id !== this.grant.userId) return this.end()

    const next: StoredSession = {
      accessToken: body.access_token, refreshToken: body.refresh_token, email: session.email,
      expiresAt: typeof body.expires_at === 'number' ? body.expires_at : Math.floor(Date.now() / 1000) + (Number(body.expires_in) || 3600),
    }
    const sessionVersion = await saveSession(this.grant, next)
    if (sessionVersion === null) {
      // Disconnected in the meantime. Do not leave a session behind that nobody can end.
      await endSession({ session: next })
      throw signInRequired()
    }
    this.grant = { ...this.grant, session: next, sessionVersion }
    return this.toSession(next)
  }

  /** The session cannot be revived, so the app has to connect again. */
  private async end(): Promise<never> {
    await deleteGrant(this.grant.id, this.grant.userId)
    throw signInRequired()
  }

  private toSession(session: StoredSession): Session {
    return { ...supabaseSettings(), appUrl: publicOrigin(), accessToken: session.accessToken, user: { id: this.grant.userId, email: session.email } }
  }
}

const isFresh = (session: StoredSession) => session.expiresAt - REFRESH_MARGIN_SECONDS > Date.now() / 1000

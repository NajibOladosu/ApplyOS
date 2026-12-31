import { randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { SupabaseSettings } from './config.ts'
import { ApplyOSError, signInRequired } from './errors.ts'

export interface Session extends SupabaseSettings {
  version: 1
  appUrl: string
  accessToken: string
  refreshToken: string
  /** Unix seconds. */
  expiresAt: number
  user: { id: string; email: string | null }
}

export interface TokenResponse {
  access_token: string
  refresh_token: string
  expires_in: number
  expires_at?: number
  user: { id: string; email?: string; email_confirmed_at?: string | null }
}

const REFRESH_MARGIN_SECONDS = 90
const LOCK_STALE_MS = 30_000

export function sessionFromTokens(appUrl: string, settings: SupabaseSettings, tokens: TokenResponse): Session {
  return {
    version: 1,
    appUrl,
    supabaseUrl: settings.supabaseUrl,
    supabaseAnonKey: settings.supabaseAnonKey,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: tokens.expires_at ?? Math.floor(Date.now() / 1000) + tokens.expires_in,
    user: { id: tokens.user.id, email: tokens.user.email ?? null },
  }
}

export function isTokenResponse(value: unknown): value is TokenResponse {
  const body = value as Partial<TokenResponse> | null
  return Boolean(
    body && typeof body.access_token === 'string' && typeof body.refresh_token === 'string' &&
    typeof body.expires_in === 'number' && typeof body.user?.id === 'string',
  )
}

/** One owner-only file per ApplyOS deployment, so signing in to a local server never touches production. */
export class SessionStore {
  readonly file: string

  constructor(private readonly dir: string, private readonly appUrl: string) {
    this.file = path.join(dir, `session-${new URL(appUrl).host.replace(/[^\w.-]/g, '_')}.json`)
  }

  async read(): Promise<Session | null> {
    let raw: string
    try {
      raw = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new ApplyOSError('CONFIG', `Could not read the saved session at ${this.file}.`)
    }
    try {
      const session = JSON.parse(raw) as Session
      if (session.version === 1 && session.appUrl === this.appUrl && session.accessToken && session.refreshToken && session.user?.id) {
        return session
      }
    } catch {
      // A damaged file is treated as signed out; login replaces it.
    }
    return null
  }

  async write(session: Session): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    // mkdir does not tighten a directory that already exists.
    if (process.platform !== 'win32') await chmod(this.dir, 0o700)
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(session), { mode: 0o600, flag: 'wx' })
      await rename(temporary, this.file)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true })
  }

  /**
   * Refresh tokens are single use and several MCP clients may share this file,
   * so only one process may refresh at a time.
   */
  async withLock<T>(work: () => Promise<T>): Promise<T> {
    const lock = `${this.file}.lock`
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const deadline = Date.now() + LOCK_STALE_MS + 5_000
    for (;;) {
      try {
        await (await open(lock, 'wx', 0o600)).close()
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const age = await stat(lock).then((info) => Date.now() - info.mtimeMs, () => 0)
        if (age > LOCK_STALE_MS) await rm(lock, { force: true })
        else if (Date.now() > deadline) throw new ApplyOSError('TIMEOUT', 'Another ApplyOS process is still refreshing the session. Try again.')
        else await delay(100)
      }
    }
    try {
      return await work()
    } finally {
      await rm(lock, { force: true })
    }
  }
}

export class SessionManager {
  private refreshing: Promise<Session> | null = null

  constructor(readonly store: SessionStore) {}

  /** Re-read on every call, so login and logout take effect without restarting the server. */
  async current(): Promise<Session> {
    const session = await this.store.read()
    if (!session) throw signInRequired()
    return isFresh(session) ? session : this.refresh(session)
  }

  /** Replaces `stale`, unless another process already did. Concurrent callers share one refresh. */
  refresh(stale: Pick<Session, 'accessToken'>): Promise<Session> {
    this.refreshing ??= this.refreshOnce(stale).finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  private refreshOnce(stale: Pick<Session, 'accessToken'>): Promise<Session> {
    return this.store.withLock(async () => {
      const latest = await this.store.read()
      if (!latest) throw signInRequired()
      if (latest.accessToken !== stale.accessToken && isFresh(latest)) return latest

      let response: Response
      try {
        response = await fetch(`${latest.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
          headers: { apikey: latest.supabaseAnonKey, 'content-type': 'application/json' },
          body: JSON.stringify({ refresh_token: latest.refreshToken }),
        })
      } catch {
        throw new ApplyOSError('NETWORK', 'Could not reach the ApplyOS sign-in service to refresh the session. Try again.')
      }
      const body: unknown = await response.json().catch(() => null)
      if (response.ok && isTokenResponse(body)) {
        const next = sessionFromTokens(latest.appUrl, latest, body)
        await this.store.write(next)
        return next
      }
      if ([400, 401, 403].includes(response.status)) {
        await this.store.clear()
        throw signInRequired('Your ApplyOS session has expired or was revoked.')
      }
      throw new ApplyOSError('NETWORK', `The ApplyOS sign-in service is unavailable (HTTP ${response.status}). Try again shortly.`)
    })
  }
}

function isFresh(session: Session): boolean {
  return session.expiresAt - REFRESH_MARGIN_SECONDS > Date.now() / 1000
}

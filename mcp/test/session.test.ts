import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ApiClient } from '../src/api.js'
import { loadConfig } from '../src/config.js'
import { signInWithGoogle, signInWithPassword, signOut } from '../src/login.js'
import { SessionManager, SessionStore } from '../src/session.js'
import { PASSWORD } from './fake-applyos.js'
import { createWorld, type World } from './helpers.js'

let world: World
beforeEach(async () => { world = await createWorld() })
afterEach(() => world.close())

const store = () => new SessionStore(world.config.configDir, world.config.appUrl)
const savedSession = async () => (await store().read())!

describe('configuration', () => {
  it.each([
    [{ APPLYOS_URL: 'http://applyos.example' }, /https/],
    [{ APPLYOS_URL: 'https://user:pw@applyos.example' }, /https/],
    [{ APPLYOS_ACCESS: 'admin' }, /APPLYOS_ACCESS/],
    [{ APPLYOS_TOOLSETS: 'applications,billing' }, /billing/],
    [{ APPLYOS_SUPABASE_URL: 'https://x.supabase.co' }, /both/],
  ])('refuses %o', (env, message) => {
    expect(() => loadConfig(env)).toThrow(message)
  })
})

describe('password sign-in', () => {
  it('stores the session in a file only its owner can read', async () => {
    expect((await savedSession()).user.email).toBe('ada@example.com')
    if (process.platform !== 'win32') {
      expect((await stat(store().file)).mode & 0o777).toBe(0o600)
      expect((await stat(world.config.configDir)).mode & 0o777).toBe(0o700)
    }
    expect(await readFile(store().file, 'utf8')).not.toContain(PASSWORD)
  })

  it('rejects a wrong password and keeps the existing session', async () => {
    await expect(signInWithPassword(world.config, 'ada@example.com', 'wrong')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(await savedSession()).not.toBeNull()
  })

  it('refuses an unverified account and ends the session it opened', async () => {
    await signOut(world.config)
    world.app.requests.length = 0
    world.app.emailConfirmed = null
    await expect(signInWithPassword(world.config, 'ada@example.com', PASSWORD)).rejects.toThrow(/Verify your email/)
    expect(world.app.sent('POST /auth/v1/logout')).toHaveLength(1)
    expect(await store().read()).toBeNull()
  })
})

describe('Google sign-in', () => {
  /** Plays the browser: follows the sign-in URL and returns to the callback. */
  const browser = (change: (callback: URL) => RequestInit | void) => async (address: string) => {
    const url = new URL(address)
    expect(url.searchParams.get('code_challenge_method')).toBe('s256')
    const callback = new URL(url.searchParams.get('redirect_to')!)
    expect(callback.hostname).toBe('127.0.0.1')
    const init = change(callback)
    await fetch(callback, init ?? {}).catch(() => {})
  }

  it('exchanges the code for a session', async () => {
    await signOut(world.config)
    const session = await signInWithGoogle(world.config, { port: 0, openUrl: browser((url) => url.searchParams.set('code', 'good-code')) })
    expect(session.user.id).toBe(world.app.userId)
    expect(await savedSession()).toMatchObject({ accessToken: world.app.accessToken })
  })

  it('refuses a Google account that never signed up for ApplyOS', async () => {
    await signOut(world.config)
    world.app.tables.users![0]!.email_verified = false
    await expect(signInWithGoogle(world.config, { port: 0, openUrl: browser((url) => url.searchParams.set('code', 'good-code')) }))
      .rejects.toThrow(/No verified ApplyOS account/)
    expect(await store().read()).toBeNull()
  })

  it('reports a refusal, and gives up when nobody signs in', async () => {
    await expect(signInWithGoogle(world.config, { port: 0, openUrl: browser((url) => url.searchParams.set('error', 'access_denied')) }))
      .rejects.toThrow(/cancelled/)
    await expect(signInWithGoogle(world.config, { port: 0, openUrl: () => {}, timeoutMs: 50 })).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})

describe('session refresh', () => {
  const api = () => new ApiClient(new SessionManager(store()))
  const list = (client: ApiClient) => client.select('applications', { select: 'id' })

  it('refreshes once and retries when the token is rejected', async () => {
    world.app.expireAccessToken()
    await expect(list(api())).resolves.toEqual([])
    expect(world.app.refreshes).toBe(1)
    expect((await savedSession()).refreshToken).toBe('refresh-1')
  })

  it('spends a single-use refresh token only once across concurrent calls and processes', async () => {
    world.app.expireAccessToken()
    const [one, two] = [api(), api()]
    await Promise.all([list(one), list(one), list(two), list(two)])
    expect(world.app.refreshes).toBe(1)
  })

  it('refreshes ahead of the expiry time', async () => {
    await store().write({ ...(await savedSession()), expiresAt: Math.floor(Date.now() / 1000) + 10 })
    await list(api())
    expect(world.app.refreshes).toBe(1)
  })

  it('asks for a new login and forgets the session when it was revoked', async () => {
    world.app.expireAccessToken()
    world.app.refreshToken = 'revoked-elsewhere'
    await expect(list(api())).rejects.toThrow(/applyos-mcp login/)
    expect(await store().read()).toBeNull()
  })

  it('never sends the refresh token to the app or the database', async () => {
    world.app.expireAccessToken()
    world.app.on('GET /api/ai/connections', {})
    const client = api()
    await list(client)
    await client.app('/api/ai/connections')
    const outside = world.app.requests.filter((request) => !request.path.startsWith('/auth/'))
    expect(JSON.stringify(outside)).not.toContain('refresh-')
  })

  it('recovers from a lock left behind by a crashed process', async () => {
    await mkdir(world.config.configDir, { recursive: true })
    const lock = `${store().file}.lock`
    await writeFile(lock, '')
    const old = new Date(Date.now() - 60_000)
    await utimes(lock, old, old)
    world.app.expireAccessToken()
    await expect(list(api())).resolves.toEqual([])
  })
})

describe('sign-out', () => {
  it('ends only this session and deletes the file', async () => {
    expect(await signOut(world.config)).toEqual({ wasSignedIn: true, revoked: true })
    expect(world.app.sent('POST /auth/v1/logout')[0]!.query.get('scope')).toBe('local')
    expect(await store().read()).toBeNull()
    expect(await signOut(world.config)).toEqual({ wasSignedIn: false, revoked: false })
  })

  it('deletes the file even when the server is unreachable', async () => {
    await world.app.stop()
    expect(await signOut(world.config)).toEqual({ wasSignedIn: true, revoked: false })
    expect(await store().read()).toBeNull()
  })
})

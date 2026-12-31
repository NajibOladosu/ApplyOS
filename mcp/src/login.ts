import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { resolveSupabase, type Config, type SupabaseSettings } from './config.js'
import { ApplyOSError } from './errors.js'
import { isTokenResponse, sessionFromTokens, SessionStore, type Session, type TokenResponse } from './session.js'

export const DEFAULT_CALLBACK_PORT = 8976
const BROWSER_TIMEOUT_MS = 180_000

async function authRequest(settings: SupabaseSettings, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  try {
    const response = await fetch(`${settings.supabaseUrl}/auth/v1/${path}`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      headers: { apikey: settings.supabaseAnonKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  } catch {
    throw new ApplyOSError('NETWORK', 'Could not reach the ApplyOS sign-in service. Check your connection and try again.')
  }
}

function errorCode(body: unknown): string {
  const value = body as { error_code?: unknown; code?: unknown } | null
  return String(value?.error_code ?? value?.code ?? '')
}

export async function signInWithPassword(config: Config, email: string, password: string): Promise<Session> {
  const settings = await resolveSupabase(config)
  const { status, body } = await authRequest(settings, 'token?grant_type=password', { email, password })
  if (!isTokenResponse(body)) {
    const code = errorCode(body)
    if (status === 429) throw new ApplyOSError('RATE_LIMITED', 'Too many sign-in attempts. Wait a few minutes and try again.')
    if (code === 'email_not_confirmed') throw unverified()
    if (code === 'captcha_failed') {
      throw new ApplyOSError('CONFIG', 'This deployment requires a CAPTCHA for password sign-in, which the terminal cannot show. Use: applyos-mcp login --google')
    }
    if (status >= 500) throw new ApplyOSError('NETWORK', `The ApplyOS sign-in service is unavailable (HTTP ${status}).`)
    throw new ApplyOSError('AUTH_REQUIRED', 'Email or password is incorrect.')
  }
  // The web sign-in page applies the same check.
  if (!body.user.email_confirmed_at) {
    await revoke(settings, body.access_token)
    throw unverified()
  }
  return save(config, settings, body)
}

/**
 * OAuth with PKCE and a loopback redirect. The code is useless without the
 * verifier, which never leaves this process.
 */
export async function signInWithGoogle(
  config: Config,
  options: { port?: number; openUrl?: (url: string) => void; notify?: (message: string) => void; timeoutMs?: number } = {},
): Promise<Session> {
  const settings = await resolveSupabase(config)
  const verifier = randomBytes(48).toString('base64url')
  const callback = await listenForCode(options.port ?? DEFAULT_CALLBACK_PORT, options.timeoutMs ?? BROWSER_TIMEOUT_MS)

  let code: string
  try {
    const url = new URL('/auth/v1/authorize', settings.supabaseUrl)
    url.search = new URLSearchParams({
      provider: 'google',
      redirect_to: callback.redirectUrl,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 's256',
      prompt: 'select_account',
    }).toString()
    options.notify?.(`Opening your browser. If it does not open, visit:\n\n${url}\n`)
    ;(options.openUrl ?? openInBrowser)(url.toString())
    code = await callback.code
  } finally {
    callback.close()
  }

  const { status, body } = await authRequest(settings, 'token?grant_type=pkce', { auth_code: code, code_verifier: verifier })
  if (!isTokenResponse(body)) {
    throw new ApplyOSError('AUTH_REQUIRED', `Google sign-in could not be completed (HTTP ${status}). Try again.`)
  }
  // Google sign-in creates an auth user on first use. Match the web app, which
  // accepts only accounts that finished signing up and verified their email.
  if (!(await hasVerifiedProfile(settings, body))) {
    await revoke(settings, body.access_token)
    throw new ApplyOSError('AUTH_REQUIRED', `No verified ApplyOS account uses this Google address. Sign up at ${config.appUrl}/auth/signup first.`)
  }
  return save(config, settings, body)
}

export async function signOut(config: Config): Promise<{ wasSignedIn: boolean; revoked: boolean }> {
  const store = new SessionStore(config.configDir, config.appUrl)
  return store.withLock(async () => {
    const session = await store.read()
    // Forget the local copy first: signing out must work offline.
    await store.clear()
    return { wasSignedIn: session !== null, revoked: session ? await revoke(session, session.accessToken) : false }
  })
}

async function save(config: Config, settings: SupabaseSettings, tokens: TokenResponse): Promise<Session> {
  const session = sessionFromTokens(config.appUrl, settings, tokens)
  const store = new SessionStore(config.configDir, config.appUrl)
  await store.withLock(async () => {
    const previous = await store.read()
    await store.write(session)
    if (previous) await revoke(previous, previous.accessToken)
  })
  return session
}

/** Ends only this session, so the browser and the extension stay signed in. */
async function revoke(settings: SupabaseSettings, accessToken: string): Promise<boolean> {
  return fetch(`${settings.supabaseUrl}/auth/v1/logout?scope=local`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: { apikey: settings.supabaseAnonKey, authorization: `Bearer ${accessToken}` },
  }).then((response) => response.ok, () => false)
}

async function hasVerifiedProfile(settings: SupabaseSettings, tokens: TokenResponse): Promise<boolean> {
  const url = new URL('/rest/v1/users', settings.supabaseUrl)
  url.search = new URLSearchParams({ select: 'email_verified', id: `eq.${tokens.user.id}` }).toString()
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: { apikey: settings.supabaseAnonKey, authorization: `Bearer ${tokens.access_token}` },
    })
    const rows = (await response.json()) as Array<{ email_verified?: boolean }>
    return response.ok && rows[0]?.email_verified === true
  } catch {
    throw new ApplyOSError('NETWORK', 'Could not check the ApplyOS account. Try again.')
  }
}

function unverified(): ApplyOSError {
  return new ApplyOSError('AUTH_REQUIRED', 'Verify your email address first. Use the link ApplyOS sent when you signed up.')
}

async function listenForCode(port: number, timeoutMs: number) {
  let settle: { resolve: (code: string) => void; reject: (error: Error) => void }
  const code = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject }
  })
  code.catch(() => {}) // Handled by the caller; avoids an unhandled rejection if opening the browser throws.

  const server: Server = createServer((request, response) => {
    const { port: actualPort } = server.address() as AddressInfo
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    // The Host check stops a web page from reaching this server through DNS rebinding.
    if (request.method !== 'GET' || request.headers.host !== `127.0.0.1:${actualPort}` || url.pathname !== '/callback') {
      response.writeHead(404).end()
      return
    }
    const received = url.searchParams.get('code')
    const message = received ? 'Signed in. You can close this tab and return to your terminal.' : 'Sign-in was not completed. Return to your terminal and try again.'
    response.writeHead(received ? 200 : 400, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      connection: 'close',
    }).end(message)
    if (received) settle.resolve(received)
    else settle.reject(new ApplyOSError('AUTH_REQUIRED', 'Google sign-in was cancelled or refused.'))
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(new ApplyOSError('CONFIG', `Port ${port} is in use. Close the other program or pass --port.`)))
    server.listen(port, '127.0.0.1', resolve)
  })
  const timer = setTimeout(() => {
    settle.reject(new ApplyOSError(
      'TIMEOUT',
      'No sign-in arrived. If the browser landed on the ApplyOS website instead, this deployment has not allowed the callback address yet. See "Google sign-in" in the README, or sign in with a password.',
    ))
  }, timeoutMs)

  return {
    code,
    redirectUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`,
    close: () => {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
    },
  }
}

function openInBrowser(url: string): void {
  const [command, args] = process.platform === 'darwin'
    ? ['open', [url]] as const
    : process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]] as const
      : ['xdg-open', [url]] as const
  // The URL is printed too, so a missing browser is not fatal.
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
}

/** Reads credentials from a real terminal only, so they cannot end up in shell history or an agent transcript. */
export async function promptForCredentials(): Promise<{ email: string; password: string }> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new ApplyOSError('CONFIG', 'Password sign-in needs an interactive terminal. Run "applyos-mcp login" yourself, or use "applyos-mcp login --google".')
  }
  let muted = false
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) process.stderr.write(chunk)
      done()
    },
  })
  const terminal = createInterface({ input: process.stdin, output, terminal: true })
  try {
    const email = (await terminal.question('ApplyOS email: ')).trim()
    process.stderr.write('Password (hidden): ')
    muted = true
    const password = await terminal.question('')
    process.stderr.write('\n')
    if (!email || !password) throw new ApplyOSError('INVALID_INPUT', 'Email and password are both required.')
    return { email, password }
  } finally {
    terminal.close()
  }
}

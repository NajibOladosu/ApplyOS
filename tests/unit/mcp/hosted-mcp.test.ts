// @vitest-environment node
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { inspect } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { consentToken } from '@/lib/mcp/authorization'
import { hashSecret } from '@/lib/mcp/crypto'
import { ANON_KEY, FakeSupabase, SERVICE_KEY } from '../../helpers/fake-supabase'
import { serveRoutes } from '../../helpers/hosted-app'

vi.mock('next/headers', async () => {
  const { currentRequest } = await import('../../helpers/hosted-app')
  return {
    headers: async () => currentRequest.getStore()!.headers,
    cookies: async () => ({ get: (name: string) => currentRequest.getStore()!.cookies.get(name), set: () => {} }),
  }
})
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => unknown) => void work() }))

const CALLBACK = 'http://127.0.0.1:33418/callback'
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback'
let supabase: FakeSupabase
let origin: string
const logged: string[] = []

interface Person { id: string; email: string; browser: { accessToken: string; ended: boolean } }

async function person(confirmed = true): Promise<Person> {
  const email = `${randomUUID()}@example.com`
  const id = await supabase.addUser(email, confirmed)
  return { id, email, browser: supabase.startSession(id) }
}

beforeAll(async () => {
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => { logged.push(args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))).join(' ')) })
  }
  supabase = await FakeSupabase.start()
  origin = supabase.url
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', origin)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON_KEY)
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', SERVICE_KEY)
  vi.stubEnv('AI_CONNECTION_ENCRYPTION_KEY', randomBytes(32).toString('base64'))
  vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
  serveRoutes(supabase, {
    '/api/mcp': () => import('@/app/api/mcp/route'),
    '/api/mcp/connections': () => import('@/app/api/mcp/connections/route'),
    '/api/oauth/register': () => import('@/app/api/oauth/register/route'),
    '/api/oauth/token': () => import('@/app/api/oauth/token/route'),
    '/api/oauth/revoke': () => import('@/app/api/oauth/revoke/route'),
    '/oauth/authorize': () => import('@/app/oauth/authorize/route'),
    '/oauth/decision': () => import('@/app/oauth/decision/route'),
    '/.well-known/oauth-authorization-server': () => import('@/app/.well-known/oauth-authorization-server/route'),
    '/.well-known/oauth-protected-resource/api/mcp': () => import('@/app/.well-known/oauth-protected-resource/api/mcp/route'),
  })
}, 60_000)
afterAll(() => supabase?.stop())
beforeEach(async () => {
  // Every test shares one address, so earlier tests must not use up the limits of later ones.
  const { clearRateLimit } = await import('@/lib/middleware/rate-limit')
  clearRateLimit('ip:')
  clearRateLimit('user:')
})

const json = { 'content-type': 'application/json' }
const form = (values: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(values) })
const resource = () => `${origin}/api/mcp`
const sha = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

async function register(redirectUris: string[] = [CALLBACK], name = 'Test agent') {
  const response = await fetch(`${origin}/api/oauth/register`, {
    method: 'POST', headers: json, body: JSON.stringify({ client_name: name, redirect_uris: redirectUris, token_endpoint_auth_method: 'none' }),
  })
  return { status: response.status, body: await response.json() }
}

const authorizeUrl = (values: Record<string, string>) => `${origin}/oauth/authorize?${new URLSearchParams(values)}`

/** Opens the authorization URL the way a browser does and stops at the consent page. */
async function openAuthorization(url: string) {
  const response = await fetch(url, { redirect: 'manual' })
  const location = new URL(response.headers.get('location')!)
  return { location, request: location.searchParams.get('r') ?? '', cookie: (response.headers.get('set-cookie') ?? '').split(';')[0] }
}

interface Answer { allow?: boolean; access?: string; as?: Person; origin?: string; token?: string; cookie?: string }

async function decide(pending: { request: string; cookie: string }, user: Person, answer: Answer = {}) {
  const response = await fetch(`${origin}/oauth/decision`, {
    method: 'POST',
    headers: {
      ...json, origin: answer.origin ?? origin, cookie: answer.cookie ?? pending.cookie,
      authorization: `Bearer ${(answer.as ?? user).browser.accessToken}`,
    },
    body: JSON.stringify({
      request: pending.request, token: answer.token ?? consentToken(pending.request, user.id), allow: answer.allow ?? true, access: answer.access ?? 'full',
    }),
  })
  return { status: response.status, body: await response.json() }
}

async function approve(user: Person, options: { redirectUri?: string; access?: string; clientId?: string } = {}) {
  const redirectUri = options.redirectUri ?? CALLBACK
  const clientId = options.clientId ?? (await register([redirectUri])).body.client_id as string
  const verifier = randomBytes(32).toString('base64url')
  const pending = await openAuthorization(authorizeUrl({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state: 'xyz', resource: resource(),
    code_challenge: sha(verifier), code_challenge_method: 'S256',
  }))
  const { body } = await decide(pending, user, { access: options.access })
  const code = new URL(body.redirectTo).searchParams.get('code')!
  return { clientId, verifier, code, redirectUri }
}

async function token(values: Record<string, string>) {
  const response = await fetch(`${origin}/api/oauth/token`, form(values))
  return { status: response.status, body: await response.json(), headers: response.headers }
}
const exchange = (approval: Awaited<ReturnType<typeof approve>>, changes: Record<string, string> = {}) => token({
  grant_type: 'authorization_code', client_id: approval.clientId, code: approval.code, code_verifier: approval.verifier,
  redirect_uri: approval.redirectUri, resource: resource(), ...changes,
})
const refresh = (clientId: string, refreshToken: string) =>
  token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, resource: resource() })

async function connectAs(user: Person, access = 'full') {
  const approval = await approve(user, { access })
  const { body } = await exchange(approval)
  return { clientId: approval.clientId, accessToken: body.access_token as string, refreshToken: body.refresh_token as string, scope: body.scope as string }
}

const rpc = (accessToken: string | null, body: unknown, headers: Record<string, string> = {}) => fetch(resource(), {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { ...json, accept: 'application/json, text/event-stream', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...headers },
})
const callMessage = (name: string, args: Record<string, unknown> = {}) =>
  ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

async function rpcResult(response: Response) {
  const data = /^data: (.*)$/m.exec(await response.text())
  return JSON.parse(data![1])
}
async function call(accessToken: string, name: string, args: Record<string, unknown> = {}) {
  const { result } = await rpcResult(await rpc(accessToken, callMessage(name, args)))
  return { isError: result.isError === true, data: JSON.parse(result.content[0].text) }
}

const query = async <T>(sql: string, values: unknown[] = []) => (await supabase.db.query<T>(sql, values)).rows
const grantsOf = (user: Person) => query<{ id: string }>('select id from public.mcp_grants where user_id = $1', [user.id])
const addApplication = async (user: Person, title: string) =>
  (await query<{ id: string }>('insert into public.applications (user_id, title) values ($1, $2) returning id', [user.id, title]))[0].id

/** The official SDK's client side, which does discovery, registration, PKCE and refresh by itself. */
class MemoryProvider implements OAuthClientProvider {
  readonly redirectUrl = CALLBACK
  readonly clientMetadata = { client_name: 'SDK client', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }
  authorizationUrl: URL | null = null
  private client?: OAuthClientInformationMixed
  saved?: OAuthTokens
  private verifier = ''
  state = () => 'state-from-client'
  clientInformation = () => this.client
  saveClientInformation = (client: OAuthClientInformationMixed) => { this.client = client }
  tokens = () => this.saved
  saveTokens = (tokens: OAuthTokens) => { this.saved = tokens }
  redirectToAuthorization = (url: URL) => { this.authorizationUrl = url }
  saveCodeVerifier = (verifier: string) => { this.verifier = verifier }
  codeVerifier = () => this.verifier
}

describe('connecting with the official MCP client', () => {
  it('discovers, registers, asks for consent, initializes, lists and calls tools', async () => {
    const ada = await person()
    const applicationId = await addApplication(ada, 'Engineer')
    const provider = new MemoryProvider()
    const first = new StreamableHTTPClientTransport(new URL(resource()), { authProvider: provider })
    await expect(new Client({ name: 'sdk', version: '1' }).connect(first)).rejects.toThrow('Unauthorized')

    const url = provider.authorizationUrl!
    expect(url.origin + url.pathname).toBe(`${origin}/oauth/authorize`)
    expect(url.searchParams.get('resource')).toBe(resource())
    const { status, body } = await decide(await openAuthorization(url.href), ada)
    expect(status).toBe(200)
    const callback = new URL(body.redirectTo)
    expect(callback.origin + callback.pathname).toBe(CALLBACK)
    expect(callback.searchParams.get('state')).toBe('state-from-client')
    expect(callback.searchParams.get('iss')).toBe(origin)
    await first.finishAuth(callback.searchParams.get('code')!)

    const client = new Client({ name: 'sdk', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(resource()), { authProvider: provider }))
    expect(client.getServerVersion()).toMatchObject({ name: 'applyos' })
    expect(client.getInstructions()).not.toContain('npx')

    const { tools } = await client.listTools()
    expect(tools).toHaveLength(57)
    expect(JSON.stringify(tools)).not.toMatch(/localFile|saveToFolder|APPLYOS_FILES_DIR|npx/)
    expect(tools.every((tool) => tool.title && typeof tool.annotations?.readOnlyHint === 'boolean' && typeof tool.annotations.destructiveHint === 'boolean')).toBe(true)
    expect((await client.listPrompts()).prompts.length).toBeGreaterThan(0)

    const result = await client.callTool({ name: 'applications_list', arguments: {} })
    expect(JSON.stringify(result.content)).toContain(applicationId)
    await client.close()

    // The app holds only opaque tokens, and the database only their hashes.
    expect(provider.saved!.access_token).toMatch(/^aos_at_/)
    const stored = JSON.stringify(await query('select * from public.mcp_tokens t join public.mcp_grants g on g.id = t.grant_id'))
    expect(stored).toContain(hashSecret(provider.saved!.access_token))
    for (const secret of [provider.saved!.access_token, provider.saved!.refresh_token!, ...supabase.sessions.map((session) => session.accessToken)]) {
      expect(stored).not.toContain(secret)
    }
  })

  it('reads user data with the user\'s own session, never with the service role or the MCP token', async () => {
    const user = await person()
    const { accessToken } = await connectAs(user)
    supabase.handlers.unshift((url) => (url.pathname === '/api/ai/connections' ? () => Response.json({ textSource: 'applyos' }) : null))
    supabase.requests.length = 0
    expect((await call(accessToken, 'applyos_status')).data).toMatchObject({ account: user.email, access: 'full', localFiles: 'disabled', ai: { textSource: 'applyos' } })
    await call(accessToken, 'applications_list')
    supabase.handlers.shift()

    const own = supabase.activeSessions(user.id).map((session) => `Bearer ${session.accessToken}`)
    const data = supabase.requests.filter((request) => request.path.startsWith('/rest/v1/applications') || request.path === '/api/ai/connections')
    expect(data.length).toBeGreaterThanOrEqual(2)
    expect(data.every((request) => own.includes(request.authorization))).toBe(true)
    const service = supabase.requests.filter((request) => request.authorization === `Bearer ${SERVICE_KEY}`).map((request) => request.path)
    expect([...new Set(service)]).toEqual(['/rest/v1/rpc/mcp_authenticate'])
    expect(supabase.requests.filter((request) => request.path !== '/api/mcp').some((request) => `${request.search}${request.body}${request.authorization}`.includes(accessToken))).toBe(false)
  })
})

describe('pages of other websites', () => {
  const page = 'https://jobs.example/1'

  it('cannot be read through any tool', async () => {
    const user = await person()
    for (const access of ['read', 'full']) {
      const { accessToken } = await connectAs(user, access)
      const { result: { tools } } = await rpcResult(await rpc(accessToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))
      const names = tools.map((tool: { name: string }) => tool.name)
      expect(names).toContain('applications_list')
      expect(names).not.toContain('job_parse')
      expect(names).not.toContain('questions_extract_from_url')

      supabase.requests.length = 0
      for (const [name, args] of [
        ['job_parse', { url: page }], ['job_parse', { text: 'We are hiring an engineer in London.' }], ['questions_extract_from_url', { url: page }],
      ] as const) {
        const response = await rpc(accessToken, callMessage(name, args))
        expect(response.status).toBe(200)
        expect(JSON.stringify(await rpcResult(response))).toMatch(new RegExp(`Tool ${name} not found`))
      }
      expect(supabase.requests.filter((request) => request.path.startsWith('/api/') && request.path !== '/api/mcp')).toEqual([])
    }
  })

  it('are refused by Apply Kit, which works from pasted text', async () => {
    const user = await person()
    const { accessToken } = await connectAs(user)
    const [document] = await query<{ id: string }>(
      "insert into public.documents (user_id, file_name, file_url, extracted_text) values ($1, 'cv.txt', 'x', 'Ada Lovelace, engineer with experience') returning id", [user.id],
    )
    const parsed: string[] = []
    supabase.handlers.unshift((url) => (url.pathname === '/api/apply-kit/parse'
      ? (_request, body) => { parsed.push(body.toString()); return Response.json({ title: 'Engineer', company: 'Acme', job_description: 'Build.' }) }
      : null))
    try {
      const run = async (args: Record<string, unknown>) =>
        rpcResult(await rpc(accessToken, callMessage('apply_kit_run', { documentId: document.id, analysis: false, coverLetter: false, ...args })))
      expect(JSON.stringify(await run({ url: page }))).toMatch(/Invalid arguments|Input validation error/)
      expect(parsed).toEqual([])

      const text = 'We are hiring an engineer in London.'
      const { result } = await run({ text })
      expect(JSON.parse(result.content[0].text)).toMatchObject({ job: { title: 'Engineer', company: 'Acme' }, linkedDocumentId: document.id, errors: {} })
      expect(parsed.map((body) => JSON.parse(body))).toEqual([{ text }])
    } finally {
      supabase.handlers.shift()
    }
  })
})

describe('discovery', () => {
  it('answers without a token with a challenge that leads to the metadata', async () => {
    const response = await rpc(null, { jsonrpc: '2.0', id: 1, method: 'initialize' })
    expect(response.status).toBe(401)
    const header = response.headers.get('www-authenticate')!
    expect(header).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`)
    expect(header).not.toContain('error=')

    const protectedResource = await (await fetch(`${origin}/.well-known/oauth-protected-resource/api/mcp`)).json()
    expect(protectedResource).toMatchObject({ resource: resource(), authorization_servers: [origin], scopes_supported: ['applyos:read', 'applyos:draft', 'applyos:write'] })
    const server = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json()
    expect(server).toMatchObject({
      issuer: origin, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    })
  })
})

describe('registration', () => {
  it('keeps only safe callbacks and cleans the name', async () => {
    const { status, body } = await register([CLAUDE, 'https://evil.example/callback', 'http://localhost:1234/cb'], 'Cla\u202Eude\u200B\n  app')
    expect(status).toBe(201)
    expect(body).toMatchObject({ client_name: 'Claude app', redirect_uris: [CLAUDE, 'http://localhost:1234/cb'], token_endpoint_auth_method: 'none' })
    expect(body).not.toHaveProperty('client_secret')
  })

  it('refuses unsafe callbacks and malformed bodies', async () => {
    expect(await register(['https://evil.example/callback', 'javascript:alert(1)', 'https://claude.ai.evil.example/api/mcp/auth_callback']))
      .toMatchObject({ status: 400, body: { error: 'invalid_redirect_uri' } })
    for (const body of ['', '[]', '{', JSON.stringify({ redirect_uris: [CALLBACK], padding: 'x'.repeat(20_000) })]) {
      const response = await fetch(`${origin}/api/oauth/register`, { method: 'POST', headers: json, body })
      expect([response.status, (await response.json()).error]).toEqual([400, 'invalid_client_metadata'])
    }
  })
})

describe('authorization', () => {
  const valid = async () => ({
    response_type: 'code', client_id: (await register()).body.client_id as string, redirect_uri: CALLBACK, state: 's',
    code_challenge: sha('x'.repeat(43)), code_challenge_method: 'S256', resource: resource(),
  })

  it('never redirects to an address the app did not register', async () => {
    const request = await valid()
    for (const [changes, problem] of [
      [{ redirect_uri: 'https://evil.example/' }, 'redirect'], [{ redirect_uri: CLAUDE }, 'redirect'],
      [{ redirect_uri: 'http://127.0.0.1:1/other' }, 'redirect'], [{ client_id: 'mcp_unknown' }, 'client'],
    ] as const) {
      const { location } = await openAuthorization(authorizeUrl({ ...request, ...changes }))
      expect(location.href).toBe(`${origin}/oauth/consent?problem=${problem}`)
    }
    // Native apps listen on a different port every time.
    expect((await openAuthorization(authorizeUrl({ ...request, redirect_uri: 'http://127.0.0.1:50999/callback' }))).request).toHaveLength(22)
  })

  it('reports other mistakes to the app', async () => {
    const request = await valid()
    for (const [changes, error] of [
      [{ response_type: 'token' }, 'unsupported_response_type'], [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: 'short' }, 'invalid_request'], [{ resource: 'https://other.example/mcp' }, 'invalid_target'], [{ scope: 'admin' }, 'invalid_scope'],
    ] as const) {
      const { location } = await openAuthorization(authorizeUrl({ ...request, ...changes }))
      expect(location.href.startsWith(`${CALLBACK}?`)).toBe(true)
      expect(Object.fromEntries(location.searchParams)).toMatchObject({ error, state: 's', iss: origin })
    }
  })

  it('keeps the request out of the consent URL', async () => {
    const { location, cookie } = await openAuthorization(authorizeUrl({ ...(await valid()), state: 'private-state' }))
    expect([...location.searchParams.keys()]).toEqual(['r'])
    expect(cookie).not.toContain('private-state')
  })

  it('accepts an answer only from the page that asked, for the account it was shown to', async () => {
    const [ada, bob] = [await person(), await person()]
    const request = await valid()
    const pending = await openAuthorization(authorizeUrl(request))
    const other = await openAuthorization(authorizeUrl(request))
    expect((await decide(pending, ada, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await decide(pending, ada, { as: bob })).status).toBe(409)
    expect((await decide(pending, ada, { token: consentToken(other.request, ada.id) })).status).toBe(409)
    expect((await decide(pending, ada, { cookie: '' })).status).toBe(400)
    // Not the last character: its lowest bits are padding, so another letter can mean the same bytes.
    const altered = pending.cookie.replace(/.(?=.{20}$)/, (letter) => (letter === 'A' ? 'B' : 'A'))
    expect((await decide(pending, ada, { cookie: altered })).status).toBe(400)
    // A valid cookie of another request does not fit this one.
    expect((await decide(pending, ada, { cookie: `${pending.cookie.split('=')[0]}=${other.cookie.split('=')[1]}` })).status).toBe(400)
    expect((await decide(pending, ada, { access: 'admin' })).status).toBe(400)
    expect(await query('select 1 from public.mcp_codes where user_id = any($1)', [[ada.id, bob.id]])).toEqual([])

    const denied = await decide(pending, ada, { allow: false })
    expect(new URL(denied.body.redirectTo).searchParams.get('error')).toBe('access_denied')
  })

  it('expires waiting requests', async () => {
    const pending = await openAuthorization(authorizeUrl(await valid()))
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 60 * 1000)
    const { status } = await decide(pending, await person())
    clock.mockRestore()
    expect(status).toBe(400)
  })

  it('does not let the user grant more than the app asked for, nor an unverified account connect', async () => {
    const pending = await openAuthorization(authorizeUrl({ ...(await valid()), scope: 'applyos:read' }))
    expect((await decide(pending, await person(), { access: 'full' })).status).toBe(400)
    expect((await decide(pending, await person(false), { access: 'read' })).status).toBe(403)
  })
})

describe('tokens', () => {
  it('needs the matching verifier, client, callback and resource', async () => {
    const approval = await approve(await person())
    const other = (await register()).body.client_id as string
    for (const [changes, error] of [
      [{ code_verifier: 'y'.repeat(43) }, 'invalid_grant'], [{ client_id: other }, 'invalid_grant'], [{ redirect_uri: 'http://127.0.0.1:1/callback' }, 'invalid_grant'],
      [{ code: 'aos_code_wrong' }, 'invalid_grant'], [{ resource: 'https://other.example/' }, 'invalid_target'], [{ client_id: 'mcp_x' }, 'invalid_client'],
      [{ code_verifier: 'short' }, 'invalid_request'], [{ grant_type: 'password' }, 'unsupported_grant_type'],
    ] as const) {
      expect((await exchange(approval, changes)).body.error).toBe(error)
    }
    const response = await exchange(approval)
    expect(response.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'applyos:read applyos:draft applyos:write' })
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses repeated parameters and other encodings', async () => {
    const repeated = await fetch(`${origin}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'client_id=a&client_id=b' })
    expect((await repeated.json()).error).toBe('invalid_request')
    const asJson = await fetch(`${origin}/api/oauth/token`, { method: 'POST', headers: json, body: '{}' })
    expect((await asJson.json()).error).toBe('invalid_request')
  })

  it('refuses expired codes', async () => {
    const approval = await approve(await person())
    await query("update public.mcp_codes set expires_at = now() - interval '1 second' where code_hash = $1", [hashSecret(approval.code)])
    expect((await exchange(approval)).body.error).toBe('invalid_grant')
  })

  it('ends the connection when a code is used twice', async () => {
    const user = await person()
    const approval = await approve(user)
    const { body } = await exchange(approval)
    expect((await rpc(body.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(200)
    expect((await exchange(approval)).body.error).toBe('invalid_grant')
    expect((await rpc(body.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401)
  })

  it('issues at most one pair when a code is used twice at once, and leaves no session behind', async () => {
    const user = await person()
    const approval = await approve(user)
    const results = await Promise.all([exchange(approval), exchange(approval), exchange(approval)])
    expect(results.filter((result) => result.status === 200).length).toBeLessThanOrEqual(1)
    expect(await grantsOf(user)).toEqual([])
    expect(results.filter((result) => result.status !== 200).every((result) => result.body.error === 'invalid_grant')).toBe(true)
  })

  it('rotates refresh tokens and ends the connection when one is used again', async () => {
    const user = await person()
    const first = await connectAs(user)
    const second = await refresh(first.clientId, first.refreshToken)
    expect(second.status).toBe(200)
    expect(second.body.refresh_token).not.toBe(first.refreshToken)
    expect((await rpc(second.body.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(200)

    expect((await refresh(first.clientId, first.refreshToken)).body.error).toBe('invalid_grant')
    expect((await rpc(second.body.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401)
    expect((await refresh(first.clientId, second.body.refresh_token)).body.error).toBe('invalid_grant')
    // Only the browser session is left.
    expect(supabase.activeSessions(user.id)).toHaveLength(1)
  })

  it('does not accept a refresh token from another app, nor an access token as a refresh token', async () => {
    const connection = await connectAs(await person())
    const other = (await register()).body.client_id as string
    expect((await refresh(other, connection.refreshToken)).body.error).toBe('invalid_grant')
    expect((await refresh(connection.clientId, connection.accessToken)).body.error).toBe('invalid_grant')
    expect((await refresh(connection.clientId, connection.refreshToken)).status).toBe(200)
  })

  it('stops accepting expired tokens, expired connections and tokens for another resource', async () => {
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    const connection = await connectAs(await person())
    const hash = hashSecret(connection.accessToken)
    const grant = 'where id = (select grant_id from public.mcp_tokens where token_hash = $1)'

    await query(`update public.mcp_grants set resource = 'https://other.example/api/mcp' ${grant}`, [hash])
    expect((await rpc(connection.accessToken, list)).status).toBe(401)
    await query(`update public.mcp_grants set resource = $2 ${grant}`, [hash, resource()])
    expect((await rpc(connection.accessToken, list)).status).toBe(200)

    await query("update public.mcp_tokens set expires_at = now() - interval '1 second' where token_hash = $1", [hash])
    const expired = await rpc(connection.accessToken, list)
    expect(expired.status).toBe(401)
    expect(expired.headers.get('www-authenticate')).toContain('error="invalid_token"')

    const next = await refresh(connection.clientId, connection.refreshToken)
    await query(`update public.mcp_grants set expires_at = now() - interval '1 second' ${grant}`, [hashSecret(next.body.access_token)])
    expect((await rpc(next.body.access_token, list)).status).toBe(401)
    expect((await refresh(connection.clientId, next.body.refresh_token)).body.error).toBe('invalid_grant')
  })

  it('replaces an older connection of the same app and keeps at most 20 per user', async () => {
    const user = await person()
    const first = await approve(user)
    await exchange(first)
    await exchange(await approve(user, { clientId: first.clientId }))
    expect(await grantsOf(user)).toHaveLength(1)
    for (let index = 0; index < 20; index += 1) await connectAs(user)
    expect(await grantsOf(user)).toHaveLength(20)
    expect(supabase.activeSessions(user.id)).toHaveLength(21)
  })
})

describe('permissions', () => {
  it('limits a read-only connection and names the missing scope', async () => {
    const user = await person()
    const { accessToken, scope } = await connectAs(user, 'read')
    expect(scope).toBe('applyos:read')
    const { result } = await rpcResult(await rpc(accessToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))
    const names = result.tools.map((tool: { name: string }) => tool.name)
    expect(names).toContain('applications_list')
    expect(names).not.toContain('applications_create')
    expect(result.tools.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint)).toBe(true)

    const refused = await rpc(accessToken, callMessage('applications_create', { title: 'x' }))
    expect(refused.status).toBe(403)
    expect(refused.headers.get('www-authenticate')).toContain('error="insufficient_scope"')
    expect(refused.headers.get('www-authenticate')).toContain('scope="applyos:read applyos:draft applyos:write"')
    // Hiding the call in a batch does not help.
    expect((await rpc(accessToken, [callMessage('applications_list'), callMessage('applications_create', { title: 'x' })])).status).toBe(403)
    expect(await query('select 1 from public.applications where user_id = $1', [user.id])).toEqual([])
  })
})

describe('isolation between users', () => {
  it('keeps simultaneous users apart', async () => {
    const people = await Promise.all(Array.from({ length: 4 }, () => person()))
    const connections = await Promise.all(people.map((user) => connectAs(user)))
    const ids = await Promise.all(people.map((user, index) => addApplication(user, `Job ${index}`)))
    const lists = await Promise.all([...connections, ...connections].map(({ accessToken }) => call(accessToken, 'applications_list')))
    lists.forEach((list, index) => {
      const text = JSON.stringify(list.data)
      ids.forEach((id, owner) => expect(text.includes(id)).toBe(owner === index % 4))
    })
    expect((await call(connections[0].accessToken, 'application_context', { applicationId: ids[1] })).data.error).toBe('NOT_FOUND')
  })

  it('keeps drafts between requests, for their owner only and for a day', async () => {
    const [ada, bob] = [await person(), await person()]
    const [adaToken, bobToken] = [(await connectAs(ada)).accessToken, (await connectAs(bob)).accessToken]
    const [document] = await query<{ id: string }>(
      "insert into public.documents (user_id, file_name, file_url, extracted_text) values ($1, 'cv.txt', 'x', 'Ada Lovelace, engineer with experience') returning id", [ada.id],
    )
    supabase.handlers.unshift((url) => {
      if (url.pathname === '/api/editor/parse-text') return () => Response.json({ blocks: [{ type: 'paragraph', content: 'Ada Lovelace' }] })
      if (url.pathname === '/api/editor/export-docx') return () => new Response('PK\x03\x04file')
      return null
    })
    const { data } = await call(adaToken, 'resume_parse_text', { documentId: document.id })
    expect(data).toHaveProperty('draftId')
    const exportDraft = { draftId: data.draftId, fileType: 'docx' }
    expect(await call(adaToken, 'resume_export', exportDraft)).toMatchObject({ isError: false, data: { fileName: 'resume.docx' } })
    expect((await call(bobToken, 'resume_export', exportDraft)).data.error).toBe('NOT_FOUND')

    await query("update public.mcp_resume_drafts set created_at = now() - interval '2 days', expires_at = now() - interval '1 day' where id = $1", [data.draftId])
    expect((await call(adaToken, 'resume_export', exportDraft)).data.error).toBe('NOT_FOUND')
    for (let index = 0; index < 22; index += 1) await call(adaToken, 'resume_parse_text', { documentId: document.id })
    supabase.handlers.shift()
    expect(await query('select count(*)::int as count from public.mcp_resume_drafts where user_id = $1', [ada.id])).toEqual([{ count: 20 }])
  })

  it('gives browser roles no way to the private tables', async () => {
    const user = await person()
    await connectAs(user)
    for (const authorization of [`Bearer ${user.browser.accessToken}`, `Bearer ${ANON_KEY}`]) {
      const headers = { authorization, apikey: ANON_KEY, ...json }
      for (const table of ['mcp_clients', 'mcp_grants', 'mcp_codes', 'mcp_tokens']) {
        expect((await fetch(`${origin}/rest/v1/${table}?select=*`, { headers })).status).toBe(403)
      }
      const direct = await fetch(`${origin}/rest/v1/rpc/mcp_authenticate`, { method: 'POST', headers, body: JSON.stringify({ p_access_hash: 'x', p_resource: 'x' }) })
      expect(direct.status).toBe(403)
    }
    const forged = await fetch(`${origin}/rest/v1/mcp_resume_drafts`, {
      method: 'POST', headers: { authorization: `Bearer ${user.browser.accessToken}`, apikey: ANON_KEY, ...json },
      body: JSON.stringify({ user_id: (await person()).id, draft: {} }),
    })
    expect(forged.status).toBe(403)
  })
})

describe('disconnecting', () => {
  const connections = (user: Person, init: RequestInit = {}) => fetch(`${origin}/api/mcp/connections`, {
    ...init, headers: { ...json, origin, authorization: `Bearer ${user.browser.accessToken}`, ...init.headers },
  })

  it('works from Settings, at once and only for the owner', async () => {
    const [ada, bob] = [await person(), await person()]
    const { accessToken, refreshToken, clientId } = await connectAs(ada, 'draft')
    const listed = await (await connections(ada)).json()
    expect(listed.connections).toEqual([expect.objectContaining({ name: 'Test agent', access: 'draft' })])
    expect(Object.keys(listed.connections[0]).sort()).toEqual(['access', 'connectedAt', 'id', 'lastUsedAt', 'name'])
    const body = JSON.stringify({ id: listed.connections[0].id })

    expect((await connections(bob, { method: 'DELETE', body })).status).toBe(200)
    expect((await connections(ada, { method: 'DELETE', body, headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect(await grantsOf(ada)).toHaveLength(1)

    expect(await (await connections(ada, { method: 'DELETE', body })).json()).toEqual({ connections: [] })
    expect((await rpc(accessToken, callMessage('applications_list'))).status).toBe(401)
    expect((await refresh(clientId, refreshToken)).body.error).toBe('invalid_grant')
    // The connection's session is over. The browser stays signed in.
    expect(supabase.activeSessions(ada.id)).toEqual([ada.browser])
  })

  it('works from the app', async () => {
    const user = await person()
    const { accessToken, refreshToken, clientId } = await connectAs(user)
    const revoke = (values: Record<string, string>) => fetch(`${origin}/api/oauth/revoke`, form(values))
    expect((await revoke({ token: 'unknown', client_id: clientId })).status).toBe(200)
    expect((await revoke({ token: refreshToken, client_id: (await register()).body.client_id })).status).toBe(200)
    expect(await grantsOf(user)).toHaveLength(1)
    expect((await revoke({ token: refreshToken, client_id: clientId })).status).toBe(200)
    expect((await rpc(accessToken, callMessage('applications_list'))).status).toBe(401)
  })

  it('happens when the account is deleted', async () => {
    const user = await person()
    const { accessToken } = await connectAs(user)
    await query('delete from auth.users where id = $1', [user.id])
    expect(await grantsOf(user)).toEqual([])
    expect((await rpc(accessToken, callMessage('applications_list'))).status).toBe(401)
  })
})

describe('the ApplyOS session behind a connection', () => {
  /** The next tool call finds its session expired. */
  async function connectWithExpiredSession() {
    const user = await person()
    supabase.accessTokenSeconds = 10
    const connection = await connectAs(user)
    supabase.accessTokenSeconds = 3600
    return { user, ...connection }
  }

  it('is refreshed once, however many requests need it', async () => {
    const { user, accessToken } = await connectWithExpiredSession()
    supabase.requests.length = 0
    const results = await Promise.all(Array.from({ length: 6 }, () => call(accessToken, 'applications_list')))
    expect(results.every((result) => !result.isError)).toBe(true)
    expect(supabase.requests.filter((request) => request.search.includes('refresh_token'))).toHaveLength(1)
    expect(supabase.activeSessions(user.id)).toHaveLength(2)
  })

  it('makes the app reconnect once ApplyOS has ended it', async () => {
    const { user, accessToken } = await connectWithExpiredSession()
    for (const session of supabase.activeSessions(user.id)) session.ended = true
    const response = await rpc(accessToken, callMessage('applications_list'))
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"')
    expect(await grantsOf(user)).toEqual([])
  })

  it('survives an outage of the sign-in service', async () => {
    const { user, accessToken } = await connectWithExpiredSession()
    supabase.handlers.unshift((url) => (url.pathname === '/auth/v1/token' ? () => new Response('down', { status: 503 }) : null))
    expect((await call(accessToken, 'applications_list')).data).toMatchObject({ error: 'NETWORK' })
    supabase.handlers.shift()
    expect(await grantsOf(user)).toHaveLength(1)
    expect((await call(accessToken, 'applications_list')).isError).toBe(false)
  })
})

describe('invalid requests', () => {
  it('refuses them before doing any work', async () => {
    const { accessToken } = await connectAs(await person())
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    expect((await rpc(accessToken, '{')).status).toBe(400)
    expect((await rpc(accessToken, '"text"')).status).toBe(400)
    expect((await rpc(accessToken, 'null')).status).toBe(400)
    expect((await rpc(accessToken, { ...list, padding: 'x'.repeat(4 * 1024 * 1024) })).status).toBe(413)
    expect((await rpc(accessToken, list, { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await rpc(accessToken, list, { accept: 'application/json' })).status).toBe(406)
    expect((await rpc(accessToken, list, { 'mcp-protocol-version': '1999-01-01' })).status).toBe(400)
    expect((await rpc(accessToken, list, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await rpc(accessToken, list, { origin: 'https://claude.ai' })).status).toBe(200)
    expect((await fetch(`${resource()}?access_token=${accessToken}`, { method: 'POST', headers: json, body: JSON.stringify(list) })).status).toBe(401)
    for (const method of ['GET', 'DELETE']) expect((await fetch(resource(), { method })).status).toBe(405)
    const { POST } = await import('@/app/api/mcp/route')
    const { NextRequest } = await import('next/server')
    expect((await POST(new NextRequest('https://other.example/api/mcp', { method: 'POST', headers: { host: 'other.example' } }))).status).toBe(421)
  })

  it('rejects bad arguments and anything about local files', async () => {
    const { accessToken } = await connectAs(await person())
    for (const [name, args] of [
      ['application_context', { applicationId: 'not-a-uuid' }], ['application_context', {}], ['no_such_tool', {}],
      ['documents_upload', { files: [{ fileName: 'passwd', localFile: true }] }],
      ['resume_export', { fileType: 'pdf', blocks: [{ type: 'paragraph', content: 'x' }], saveToFolder: true }],
      ['audio_transcribe', { fileName: 'a.wav', localFile: true }],
    ] as const) {
      const { result } = await rpcResult(await rpc(accessToken, callMessage(name, args)))
      expect(result.isError).toBe(true)
    }
  })

  it('limits requests per user', async () => {
    const { accessToken } = await connectAs(await person())
    const statuses: number[] = []
    while (statuses.length < 305) {
      statuses.push(...await Promise.all(Array.from({ length: 61 }, () =>
        rpc(accessToken, { jsonrpc: '2.0', method: 'notifications/initialized' }).then((response) => response.status))))
    }
    expect(statuses.filter((status) => status === 429)).toHaveLength(5)
  })
})

it('cleans up apps and connections that can no longer be used', async () => {
  const [active, idle] = [await person(), await person()]
  const kept = await connectAs(active)
  const lapsed = await connectAs(idle)
  const unused = (await register()).body.client_id as string
  await query("update public.mcp_tokens t set expires_at = now() - interval '1 day' from public.mcp_grants g where g.id = t.grant_id and g.user_id = $1", [idle.id])
  await query("update public.mcp_clients set last_used_at = now() - interval '31 days' where id = any($1)", [[kept.clientId, lapsed.clientId, unused]])
  await query('select public.mcp_cleanup()')
  expect(await grantsOf(idle)).toEqual([])
  expect(await grantsOf(active)).toHaveLength(1)
  expect(await query('select id from public.mcp_clients where id = any($1)', [[kept.clientId, lapsed.clientId, unused]])).toEqual([{ id: kept.clientId }])
})

it('writes no tokens, codes, sessions or addresses to the log', () => {
  const text = logged.join('\n')
  expect(text).not.toMatch(/aos_(at|rt|code)_|eyJ|@example\.com/)
})

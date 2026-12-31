import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'

type Row = Record<string, unknown>
export interface Recorded { method: string; path: string; query: URLSearchParams; headers: IncomingMessage['headers']; body: string; json: Row | null }
type Handler = (request: Recorded, response: ServerResponse) => unknown

export const PASSWORD = 'correct horse battery staple'
export const ANON_KEY = 'anon-key-for-tests'

/** Looks like a JWT, because the ApplyOS server accepts only that form as a bearer token. */
const token = () => ['e30', Buffer.from(randomUUID()).toString('base64url'), 'c2ln'].join('.')

/** Column defaults of the real database that the tools rely on. */
const DEFAULTS: Record<string, Row> = {
  applications: { archived: false },
  interview_sessions: { status: 'in_progress', conversation_mode: false },
}

/**
 * Stands in for both the ApplyOS app and its Supabase project on one local
 * port. Tables hold rows for several users and are filtered by the token's
 * user, the way row level security does.
 */
export class FakeApplyOS {
  readonly userId = randomUUID()
  readonly requests: Recorded[] = []
  readonly routes = new Map<string, Handler>()
  tables: Record<string, Row[]> = {}
  accessToken = token()
  refreshToken = 'refresh-0'
  refreshes = 0
  emailConfirmed: string | null = '2026-01-01T00:00:00Z'
  pkceChallenge = ''
  url = ''
  private readonly server = createServer((request, response) => void this.handle(request, response))

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    this.tables.users = [{ id: this.userId, email: 'ada@example.com', name: 'Ada', email_verified: true, autofill_profile: null, updated_at: null }]
    return this
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  /** `reply` may be a JSON body or a handler. */
  on(route: string, reply: Handler | Row, status = 200): void {
    this.routes.set(route, typeof reply === 'function' ? reply : (_request, response) => send(response, status, reply))
  }

  sent(route: string): Recorded[] {
    const [method, path] = route.split(' ')
    return this.requests.filter((request) => request.method === method && request.path === path)
  }

  tokens() {
    return {
      access_token: this.accessToken, refresh_token: this.refreshToken, expires_in: 3600, token_type: 'bearer',
      user: { id: this.userId, email: 'ada@example.com', email_confirmed_at: this.emailConfirmed },
    }
  }

  /** Makes the current access token stop working, like an expiry would. */
  expireAccessToken(): void {
    this.accessToken = token()
  }

  private async handle(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of incoming) chunks.push(chunk as Buffer)
    const url = new URL(incoming.url ?? '/', this.url)
    const body = Buffer.concat(chunks).toString('latin1')
    let json: Row | null = null
    try {
      json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Row
    } catch { /* not JSON */ }
    const request: Recorded = { method: incoming.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: incoming.headers, body, json }
    this.requests.push(request)

    if (url.pathname === '/api/mcp/config') return send(response, 200, { version: 1, supabaseUrl: this.url, supabaseAnonKey: ANON_KEY })
    if (url.pathname.startsWith('/auth/v1/')) return this.auth(request, response)
    if (incoming.headers.authorization !== `Bearer ${this.accessToken}`) return send(response, 401, { error: 'Unauthorized' })
    if (url.pathname.startsWith('/rest/v1/')) return this.rest(request, response)
    const handler = this.routes.get(`${request.method} ${request.path}`)
    if (!handler) return send(response, 404, { error: 'No such route' })
    await handler(request, response)
  }

  private auth({ path, query, json, headers }: Recorded, response: ServerResponse): void {
    if (headers.apikey !== ANON_KEY) return send(response, 401, { message: 'No API key' })
    if (path === '/auth/v1/logout') return void response.writeHead(204).end()
    const grant = query.get('grant_type')
    if (grant === 'password') {
      return json?.password === PASSWORD ? send(response, 200, this.tokens()) : send(response, 400, { error_code: 'invalid_credentials' })
    }
    if (grant === 'pkce') {
      return json?.auth_code === 'good-code' && typeof json.code_verifier === 'string'
        ? send(response, 200, this.tokens()) : send(response, 400, { error_code: 'bad_code' })
    }
    if (json?.refresh_token !== this.refreshToken) return send(response, 400, { error_code: 'refresh_token_not_found' })
    this.refreshes += 1
    this.refreshToken = `refresh-${this.refreshes}`
    this.accessToken = token()
    send(response, 200, this.tokens())
  }

  private rest(request: Recorded, response: ServerResponse): void {
    if (request.headers.apikey !== ANON_KEY) return send(response, 401, { message: 'No API key' })
    const table = request.path.split('/').at(-1)!
    const rows = (this.tables[table] ??= [])
    const visible = rows.filter((row) => (row.user_id === undefined || row.user_id === this.userId) && matches(row, request.query))
    if (request.method === 'POST') {
      const conflict = request.query.get('on_conflict')?.split(',')
      const added: Row[] = []
      for (const input of ([] as Row[]).concat(request.json as Row | Row[])) {
        if (input.user_id !== undefined && input.user_id !== this.userId) return send(response, 403, { code: '42501', message: 'violates row-level security policy for table "secret_table"' })
        const existing = conflict && rows.find((row) => conflict.every((column) => row[column] === input[column]))
        if (existing) {
          if (String(request.headers.prefer).includes('merge')) added.push(Object.assign(existing, input))
          continue
        }
        const row = { id: randomUUID(), ...DEFAULTS[table], ...input }
        rows.push(row)
        added.push(row)
      }
      return send(response, 201, added)
    }
    if (request.method === 'PATCH') return send(response, 200, visible.map((row) => Object.assign(row, request.json)))
    if (request.method === 'DELETE') {
      this.tables[table] = rows.filter((row) => !visible.includes(row))
      return send(response, 200, visible)
    }
    const offset = Number(request.query.get('offset') ?? 0)
    const columns = request.query.get('select')?.split(',')
    send(response, 200, visible.slice(offset, offset + Number(request.query.get('limit') ?? 1000))
      .map((row) => (columns && columns[0] !== '*' ? Object.fromEntries(columns.map((column) => [column, row[column] ?? null])) : row)))
  }
}

function matches(row: Row, query: URLSearchParams): boolean {
  for (const [column, filter] of query) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict', 'or'].includes(column)) continue
    const actual = row[column] ?? null
    if (filter.startsWith('eq.')) {
      if (String(actual) !== filter.slice(3)) return false
    } else if (filter === 'is.null') {
      if (actual !== null) return false
    } else if (filter.startsWith('in.(')) {
      if (!filter.slice(4, -1).split(',').includes(`"${String(actual)}"`)) return false
    } else throw new Error(`Unsupported filter ${column}=${filter}`)
  }
  return true
}

export function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json', 'content-encoding': 'gzip', ...headers })
  response.end(gzipSync(JSON.stringify(body)))
}

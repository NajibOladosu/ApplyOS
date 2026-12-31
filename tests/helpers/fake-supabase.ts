import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { PGlite, type Transaction } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'

/**
 * A small stand-in for a Supabase project, for tests only. The database is real
 * PostgreSQL (PGlite) with every migration applied, and each request runs as
 * anon, authenticated or service_role, so grants, policies, constraints and
 * functions behave as in production. Only the HTTP layers are imitated.
 */

export const ANON_KEY = 'anon-key-for-tests'
export const SERVICE_KEY = 'service-key-for-tests'

/** What Supabase provides before the first migration runs. */
const PLATFORM = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create schema storage;
  grant usage on schema public, auth to anon, authenticated, service_role;
  create table auth.users (
    id uuid primary key default gen_random_uuid(), email text unique, email_confirmed_at timestamptz,
    raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}',
    created_at timestamptz default now(), updated_at timestamptz default now()
  );
  create function auth.uid() returns uuid language sql stable as
    $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  create function auth.role() returns text language sql stable as
    $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
  create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`

interface AuthSession { id: string; userId: string; accessToken: string; refreshToken: string; ended: boolean }
interface Caller { role: 'anon' | 'authenticated' | 'service_role'; userId: string | null }
export interface Recorded { method: string; path: string; search: string; body: string; authorization: string }
type Handler = (request: IncomingMessage, body: Buffer) => Promise<Response> | Response

const identifier = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unsupported identifier: ${name}`)
  return `"${name}"`
}
/** Embedded rows are found through these foreign keys. */
const EMBEDS: Record<string, string> = { mcp_clients: 'client_id', mcp_grants: 'grant_id' }
const OPERATORS: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }

export class FakeSupabase {
  url = ''
  readonly sessions: AuthSession[] = []
  readonly requests: Recorded[] = []
  /** Answers before anything else, for example to serve the app itself or to simulate an outage. */
  readonly handlers: Array<(url: URL, request: IncomingMessage) => Handler | null> = []
  accessTokenSeconds = 3600
  private readonly links = new Map<string, string>()
  private readonly server = createServer((request, response) => void this.handle(request, response))
  private constructor(readonly db: PGlite) {}

  static async start(port = 0): Promise<FakeSupabase> {
    const db = await PGlite.create({ extensions: { pgcrypto, uuid_ossp } })
    await db.exec(PLATFORM)
    const migrations = path.resolve(import.meta.dirname, '../../supabase/migrations')
    for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
      await db.exec(readFileSync(path.join(migrations, file), 'utf8'))
    }
    const fake = new FakeSupabase(db)
    await new Promise<void>((resolve) => fake.server.listen(port, '127.0.0.1', resolve))
    fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`
    return fake
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
    await this.db.close()
  }

  async addUser(email: string, confirmed = true): Promise<string> {
    const { rows } = await this.db.query<{ id: string }>(
      'insert into auth.users (email, email_confirmed_at) values ($1, $2) returning id', [email, confirmed ? new Date() : null],
    )
    return rows[0].id
  }

  startSession(userId: string): AuthSession {
    const claims = Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + this.accessTokenSeconds, nonce: randomUUID() }))
    const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')
    const session = {
      id: randomUUID(), userId, ended: false, refreshToken: randomBytes(12).toString('base64url'),
      accessToken: `${header}.${claims.toString('base64url')}.${randomBytes(32).toString('base64url')}`,
    }
    this.sessions.push(session)
    return session
  }

  activeSessions = (userId: string) => this.sessions.filter((session) => session.userId === userId && !session.ended)

  private caller(request: IncomingMessage): Caller | null {
    const token = (request.headers.authorization ?? '').replace(/^Bearer /, '')
    if (token === SERVICE_KEY) return { role: 'service_role', userId: null }
    if (!token || token === ANON_KEY) return { role: 'anon', userId: null }
    const session = this.sessions.find((candidate) => candidate.accessToken === token)
    return session && !session.ended ? { role: 'authenticated', userId: session.userId } : null
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    const url = new URL(request.url!, this.url)
    this.requests.push({
      method: request.method!, path: url.pathname, search: url.search, body: body.toString('utf8'), authorization: request.headers.authorization ?? '',
    })
    let result: Response
    try {
      const custom = this.handlers.map((match) => match(url, request)).find((handler) => handler !== null)
      if (custom) result = await custom(request, body)
      else if (url.pathname.startsWith('/auth/v1/')) result = await this.auth(url, request, body)
      else if (url.pathname.startsWith('/rest/v1/')) result = await this.rest(url, request, body)
      else result = Response.json({ error: 'Not found' }, { status: 404 })
    } catch (error) {
      const { code, message } = error as { code?: string; message: string }
      result = Response.json({ code: code ?? 'FAKE', message }, { status: code === '42501' ? 403 : code === '23505' ? 409 : 400 })
    }
    response.writeHead(result.status, [...result.headers].flat())
    if (result.body) for await (const chunk of result.body) response.write(chunk)
    response.end()
  }

  private async user(id: string) {
    const { rows } = await this.db.query<{ id: string; email: string; email_confirmed_at: Date | null }>(
      'select id, email, email_confirmed_at from auth.users where id = $1', [id],
    )
    return rows[0] && {
      ...rows[0], email_confirmed_at: rows[0].email_confirmed_at ?? undefined, aud: 'authenticated', role: 'authenticated',
      app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
    }
  }

  private async sessionResponse(session: AuthSession): Promise<Response> {
    return Response.json({
      access_token: session.accessToken, refresh_token: session.refreshToken, token_type: 'bearer',
      expires_in: this.accessTokenSeconds, expires_at: Math.floor(Date.now() / 1000) + this.accessTokenSeconds, user: await this.user(session.userId),
    })
  }

  private async auth(url: URL, request: IncomingMessage, body: Buffer): Promise<Response> {
    const route = `${request.method} ${url.pathname.slice('/auth/v1'.length)}`
    const caller = this.caller(request)
    const input = body.length ? JSON.parse(body.toString('utf8')) : {}
    const denied = (status = 401) => Response.json({ code: status, error_code: 'denied', msg: 'Denied' }, { status })

    if (route.startsWith('GET /admin/users/')) {
      if (caller?.role !== 'service_role') return denied(403)
      const user = await this.user(route.split('/').pop()!)
      return user ? Response.json(user) : denied(404)
    }
    if (route === 'POST /admin/generate_link') {
      if (caller?.role !== 'service_role') return denied(403)
      const { rows } = await this.db.query<{ id: string }>('select id from auth.users where email = $1', [input.email])
      const hashed = createHash('sha224').update(randomUUID()).digest('hex')
      this.links.set(hashed, rows[0].id)
      return Response.json({ ...(await this.user(rows[0].id)), hashed_token: hashed, verification_type: input.type, email_otp: '1', action_link: '', redirect_to: '' })
    }
    if (route === 'POST /verify') {
      const userId = this.links.get(input.token_hash)
      if (!userId || input.type !== 'magiclink') return denied(403)
      this.links.delete(input.token_hash)
      return this.sessionResponse(this.startSession(userId))
    }
    if (route === 'POST /token' && url.searchParams.get('grant_type') === 'refresh_token') {
      const session = this.sessions.find((candidate) => candidate.refreshToken === input.refresh_token)
      if (!session || session.ended) return denied(400)
      const next = this.startSession(session.userId)
      session.ended = true
      return this.sessionResponse(next)
    }
    if (route === 'POST /logout') {
      const token = request.headers.authorization?.replace(/^Bearer /, '')
      for (const session of this.sessions) if (session.accessToken === token) session.ended = true
      return new Response(null, { status: 204 })
    }
    if (route === 'GET /user') return caller?.userId ? Response.json(await this.user(caller.userId)) : denied(403)
    return Response.json({ msg: `Not imitated: ${route}` }, { status: 501 })
  }

  private async rest(url: URL, request: IncomingMessage, body: Buffer): Promise<Response> {
    const caller = this.caller(request)
    if (!caller) return Response.json({ code: 'PGRST301', message: 'JWT expired' }, { status: 401 })
    const target = url.pathname.slice('/rest/v1/'.length)
    const input = body.length ? JSON.parse(body.toString('utf8')) : undefined
    const wantsRows = request.method === 'GET' || String(request.headers.prefer).includes('return=representation') || target.startsWith('rpc/')

    const result = await this.db.transaction(async (transaction) => {
      await transaction.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: caller.userId ?? undefined, role: caller.role })])
      await transaction.exec(`set local role ${caller.role}`)
      return target.startsWith('rpc/')
        ? this.callFunction(transaction, target.slice(4), input ?? {})
        : this.table(transaction, target, request.method!, url.searchParams, input, wantsRows)
    })
    return wantsRows ? Response.json(result) : new Response(null, { status: 204 })
  }

  private async callFunction(transaction: Transaction, name: string, input: Record<string, unknown>): Promise<unknown> {
    const names = Object.keys(input)
    const args = names.map((key, index) => `${identifier(key)} => $${index + 1}`).join(', ')
    const { rows } = await transaction.query<Record<string, unknown>>(`select * from public.${identifier(name)}(${args})`, Object.values(input))
    // PostgREST returns a plain value for functions that do not return a table.
    return rows.length === 1 && Object.keys(rows[0]).length === 1 && name in rows[0] ? rows[0][name] : rows
  }

  private async table(
    transaction: Transaction, name: string, method: string, search: URLSearchParams, input: unknown, wantsRows: boolean,
  ): Promise<unknown[]> {
    const values: unknown[] = []
    const bind = (value: unknown) => `$${values.push(value)}`
    const table = `public.${identifier(name)}`
    const conditions: string[] = []
    for (const [column, filter] of search) {
      if (['select', 'order', 'limit', 'offset', 'columns', 'on_conflict'].includes(column)) continue
      const [, operator, operand] = /^(\w+)\.([\s\S]*)$/.exec(filter)!
      if (operator === 'is') conditions.push(`t.${identifier(column)} is ${operand === 'null' ? 'null' : operand === 'true'}`)
      else if (operator === 'in') {
        const items = [...operand.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((match) => match[1] ?? match[2])
        conditions.push(`t.${identifier(column)}::text in (${items.map(bind).join(', ') || 'null'})`)
      } else {
        if (!OPERATORS[operator]) throw new Error(`Unsupported operator: ${operator}`)
        conditions.push(`t.${identifier(column)} ${OPERATORS[operator]} ${bind(operand)}`)
      }
    }
    const where = conditions.length ? ` where ${conditions.join(' and ')}` : ''
    const columns = (search.get('select') ?? '*').split(/,(?![^(]*\))/).map((column) => {
      if (column === '*') return 't.*'
      const embed = /^(\w+)\(([\w,]+)\)$/.exec(column)
      if (!embed) return `t.${identifier(column)}`
      const inner = embed[2].split(',').map(identifier).join(', ')
      return `(select row_to_json(e) from (select ${inner} from public.${identifier(embed[1])} x where x.id = t.${identifier(EMBEDS[embed[1]])}) e) as ${identifier(embed[1])}`
    }).join(', ')
    const returning = wantsRows ? ` returning ${columns}` : ''
    const entries = (row: Record<string, unknown>) => Object.entries(row).map(([column, value]) =>
      [identifier(column), bind(value !== null && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value) : value)])

    let sql: string
    if (method === 'GET') {
      const order = (search.get('order') ?? '').split(',').filter(Boolean).map((item) => {
        const [column, direction] = item.split('.')
        return `t.${identifier(column)} ${direction === 'desc' ? 'desc' : 'asc'}`
      }).join(', ')
      sql = `select ${columns} from ${table} t${where}${order ? ` order by ${order}` : ''}${search.has('limit') ? ` limit ${Number(search.get('limit'))}` : ''}`
    } else if (method === 'POST') {
      const [row, ...more] = Array.isArray(input) ? input : [input]
      if (more.length) throw new Error('Only single inserts are imitated')
      const pairs = entries(row as Record<string, unknown>)
      sql = `insert into ${table} as t (${pairs.map(([column]) => column).join(', ')}) values (${pairs.map(([, value]) => value).join(', ')})${returning}`
    } else if (method === 'PATCH') {
      sql = `update ${table} t set ${entries(input as Record<string, unknown>).map(([column, value]) => `${column} = ${value}`).join(', ')}${where}${returning}`
    } else {
      sql = `delete from ${table} t${where}${returning}`
    }
    return (await transaction.query(sql, values)).rows
  }
}

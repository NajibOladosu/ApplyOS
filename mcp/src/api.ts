import { ApplyOSError, redact, signInRequired, type ErrorCode } from './errors.ts'
import type { Session as SavedSession } from './session.ts'

const DEFAULT_TIMEOUT_MS = 30_000
/** AI routes may chain several model calls; the longest server budget is 120 seconds per tailoring pass. */
export const AI_TIMEOUT_MS = 300_000

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  json?: unknown
  form?: () => FormData
  signal?: AbortSignal
  timeoutMs?: number
}

/** What a request needs. The refresh token stays with whoever provides the session. */
export type Session = Pick<SavedSession, 'appUrl' | 'supabaseUrl' | 'supabaseAnonKey' | 'accessToken' | 'user'>

export interface SessionSource {
  current(): Promise<Session>
  /** Replaces a session that ApplyOS rejected. */
  refresh(stale: Session): Promise<Session>
}

export type Filters = Record<string, string>
export type Row = Record<string, unknown>

/**
 * The only place that talks to the network with the user's session.
 *
 * `app*` methods call ApplyOS API routes, which own AI execution, provider
 * selection and rate limits. The table methods call Supabase's REST API with
 * the same anon key and user token as the web app, so row level security
 * decides what is visible. Neither ever receives the refresh token.
 */
export class ApiClient {
  constructor(private readonly sessions: SessionSource) {}

  async user(): Promise<Session['user'] & { appUrl: string }> {
    const session = await this.sessions.current()
    return { ...session.user, appUrl: session.appUrl }
  }

  async app<T = Row>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.appResponse(path, options)
    return this.readJson<T>(response)
  }

  async appResponse(path: string, options: RequestOptions = {}): Promise<Response> {
    const response = await this.send((session) => new URL(path, session.appUrl), () => ({}), options)
    if (!response.ok) throw await appError(response)
    return response
  }

  async select<T = Row>(table: string, filters: Filters, signal?: AbortSignal): Promise<T[]> {
    return this.rest<T>(table, filters, 'GET', undefined, undefined, signal)
  }

  async selectOne<T = Row>(table: string, filters: Filters, what: string, signal?: AbortSignal): Promise<T> {
    const [row] = await this.select<T>(table, { ...filters, limit: '1' }, signal)
    if (!row) throw new ApplyOSError('NOT_FOUND', `${what} was not found in this account.`)
    return row
  }

  async insert<T = Row>(table: string, rows: Row | Row[], options: { onConflict?: string; merge?: boolean } = {}): Promise<T[]> {
    const resolution = options.onConflict ? `,resolution=${options.merge ? 'merge' : 'ignore'}-duplicates` : ''
    const filters: Filters = options.onConflict ? { on_conflict: options.onConflict } : {}
    return this.rest<T>(table, filters, 'POST', rows, `return=representation${resolution}`)
  }

  /** `filters` must identify the target; an update that matches nothing is an error. */
  async update<T = Row>(table: string, filters: Filters, changes: Row, what: string): Promise<T> {
    const [row] = await this.rest<T>(table, filters, 'PATCH', changes, 'return=representation')
    if (!row) throw new ApplyOSError('NOT_FOUND', `${what} was not found in this account, or it cannot be changed.`)
    return row
  }

  async remove<T = Row>(table: string, filters: Filters): Promise<T[]> {
    if (Object.keys(filters).length === 0) throw new Error('Refusing an unfiltered delete')
    return this.rest<T>(table, filters, 'DELETE', undefined, 'return=representation')
  }

  private async rest<T>(
    table: string, filters: Filters, method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    json?: unknown, prefer?: string, signal?: AbortSignal,
  ): Promise<T[]> {
    const response = await this.send(
      (session) => {
        const url = new URL(`/rest/v1/${table}`, session.supabaseUrl)
        url.search = new URLSearchParams(filters).toString()
        return url
      },
      (session) => ({ apikey: session.supabaseAnonKey, ...(prefer ? { prefer } : {}) }),
      { method, json, signal },
    )
    if (!response.ok) throw await tableError(response)
    return this.readJson<T[]>(response)
  }

  private async send(
    target: (session: Session) => URL,
    extraHeaders: (session: Session) => Record<string, string>,
    options: RequestOptions,
  ): Promise<Response> {
    const attempt = async (session: Session) => {
      const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      try {
        return await fetch(target(session), {
          method: options.method ?? 'GET',
          // Never replay a session token or a body to wherever a redirect points.
          redirect: 'manual',
          signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
          headers: {
            authorization: `Bearer ${session.accessToken}`,
            accept: 'application/json',
            ...(options.json === undefined ? {} : { 'content-type': 'application/json' }),
            ...extraHeaders(session),
          },
          body: options.form ? options.form() : options.json === undefined ? undefined : JSON.stringify(options.json),
        })
      } catch {
        throw transportError(options, timeout)
      }
    }

    const session = await this.sessions.current()
    const response = await attempt(session)
    // 401 means the request was rejected before doing any work, so one retry is safe.
    if (response.status !== 401) return response
    await response.body?.cancel()
    const retried = await attempt(await this.sessions.refresh(session))
    if (retried.status === 401) {
      throw signInRequired(
        'ApplyOS rejected a newly refreshed session. The account may be signed out, or this deployment may predate MCP support.',
      )
    }
    return retried
  }

  private async readJson<T>(response: Response): Promise<T> {
    try {
      return (await response.json()) as T
    } catch {
      throw new ApplyOSError('SERVER_ERROR', 'ApplyOS returned an unreadable response. Check whether the change was saved before retrying.')
    }
  }
}

function transportError(options: RequestOptions, timeout: AbortSignal): ApplyOSError {
  const changesData = (options.method ?? 'GET') !== 'GET'
  const caution = changesData ? ' The request may still have completed, so check the saved data before retrying.' : ''
  if (options.signal?.aborted) return new ApplyOSError('TIMEOUT', `The request was cancelled.${caution}`)
  if (timeout.aborted) return new ApplyOSError('TIMEOUT', `ApplyOS did not respond in time.${caution}`)
  return new ApplyOSError('NETWORK', `Could not reach ApplyOS.${caution}`)
}

const STATUS_CODES: Record<number, ErrorCode> = {
  400: 'INVALID_INPUT', 403: 'NOT_FOUND', 404: 'NOT_FOUND', 409: 'CONFLICT', 413: 'INVALID_INPUT',
  415: 'INVALID_INPUT', 422: 'INVALID_INPUT', 429: 'RATE_LIMITED', 503: 'AI_UNAVAILABLE',
}

/** ApplyOS routes return either `{ error }` or a short plain-text reason. */
async function appError(response: Response): Promise<ApplyOSError> {
  let code = STATUS_CODES[response.status] ?? 'SERVER_ERROR'
  if (response.status >= 300 && response.status < 400) {
    return new ApplyOSError('CONFIG', 'ApplyOS redirected an API request. Set APPLYOS_URL to the canonical address of the deployment.')
  }

  const text = await response.text().catch(() => '')
  let message = ''
  let retryAfter = Number(response.headers.get('retry-after')) || undefined
  try {
    const body = JSON.parse(text) as { error?: unknown; code?: unknown; retryAfter?: unknown }
    if (body.code === 'HOSTED_AI_LIMIT') code = 'HOSTED_AI_LIMIT'
    if (typeof body.error === 'string') message = body.error
    if (typeof body.retryAfter === 'number') retryAfter = body.retryAfter
  } catch {
    // HTML means a platform error page, which has nothing useful to show.
    if (!text.trimStart().startsWith('<')) message = text
  }
  if (!message && response.status === 413) message = 'The file is too large for this ApplyOS deployment.'
  if (!message && response.status === 504) message = 'ApplyOS ran out of time. Check whether the result was saved before retrying.'
  if (code === 'HOSTED_AI_LIMIT') {
    // The agent reading this is itself the way around the limit.
    const wait = retryAfter ? ` for about ${Math.ceil(retryAfter / 60)} minutes` : ' for now'
    return new ApplyOSError(code, `The shared ApplyOS AI allowance is used up${wait}. Do not retry AI tools. Do this work yourself from the user's documents, show the user the result, and save it with a tool that does not use AI quota.`, retryAfter)
  }
  message = redact(message).slice(0, 400) || `ApplyOS returned HTTP ${response.status}.`
  if (code === 'RATE_LIMITED' && retryAfter) message += ` Retry in ${retryAfter} seconds.`
  return new ApplyOSError(code, message, code === 'RATE_LIMITED' ? retryAfter : undefined)
}

/** Database messages can reveal schema details, so only the reason category is passed on. */
async function tableError(response: Response): Promise<ApplyOSError> {
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null
  const code = typeof body?.code === 'string' ? body.code : ''
  if (code === '42501') return new ApplyOSError('NOT_FOUND', 'That record does not belong to this account, or it cannot be changed.')
  if (code === '23505') return new ApplyOSError('CONFLICT', 'That record already exists.')
  if (code === '23503') return new ApplyOSError('NOT_FOUND', 'A referenced record does not exist.')
  if (code.startsWith('22') || code.startsWith('23')) return new ApplyOSError('INVALID_INPUT', 'ApplyOS rejected one of the values.')
  if (code === '42703' || code === '42P01' || code.startsWith('PGRST20')) {
    return new ApplyOSError('SERVER_ERROR', 'This ApplyOS deployment is missing a database migration that this tool needs.')
  }
  return new ApplyOSError('SERVER_ERROR', `The ApplyOS database returned HTTP ${response.status}.`)
}

export interface ServerSentEvent {
  event: string
  data: unknown
}

export async function* readEvents(response: Response): AsyncGenerator<ServerSentEvent> {
  if (!response.body) return
  let buffer = ''
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk
    const frames = buffer.split(/\r?\n\r?\n/)
    buffer = frames.pop() ?? ''
    for (const frame of frames) {
      const event = parseFrame(frame)
      if (event) yield event
    }
  }
  // A frame without its terminating blank line was cut off, so it is not trusted.
}

function parseFrame(frame: string): ServerSentEvent | null {
  let event = 'message'
  const data: string[] = []
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (data.length === 0) return null
  try {
    return { event, data: JSON.parse(data.join('\n')) }
  } catch {
    return null
  }
}

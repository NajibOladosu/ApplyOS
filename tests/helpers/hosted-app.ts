import { AsyncLocalStorage } from 'node:async_hooks'
import type { IncomingMessage } from 'node:http'
import { NextRequest } from 'next/server'
import type { FakeSupabase } from './fake-supabase'

/** What `next/headers` returns while a handler runs. See the mock in the test file. */
export const currentRequest = new AsyncLocalStorage<NextRequest>()

type RouteHandler = (request: NextRequest) => Promise<Response> | Response
export type Routes = Record<string, () => Promise<Record<string, unknown>>>

/** Serves real route handlers next to the fake Supabase, so that clients reach both over HTTP. */
export function serveRoutes(supabase: FakeSupabase, routes: Routes): void {
  supabase.handlers.push((url, incoming) => {
    const load = routes[url.pathname]
    if (!load) return null
    return async (_request, body) => {
      const handler = (await load())[incoming.method!] as RouteHandler | undefined
      if (!handler) return new Response(null, { status: 405 })
      const request = toRequest(url, incoming, body)
      return currentRequest.run(request, () => handler(request))
    }
  })
}

function toRequest(url: URL, incoming: IncomingMessage, body: Buffer): NextRequest {
  const headers = new Headers()
  for (const [name, value] of Object.entries(incoming.headers)) if (value !== undefined) headers.set(name, String(value))
  return new NextRequest(url, {
    method: incoming.method, headers, ...(['GET', 'HEAD', 'OPTIONS'].includes(incoming.method!) ? {} : { body: new Uint8Array(body) }),
  })
}

import { NextResponse, type NextRequest } from 'next/server'
import { rateLimitMiddleware } from '@/lib/middleware/rate-limit'
import { parseAuthorizationRequest, REQUEST_TTL_SECONDS, requestCookie } from '@/lib/mcp/authorization'
import { logFailure } from '@/lib/mcp/http'
import { publicOrigin } from '@/lib/mcp/origin'

export const dynamic = 'force-dynamic'

const LIMIT = { maxRequests: 60, windowMs: 15 * 60 * 1000, message: 'Too many sign-in attempts. Try again later.' }
const redirect = (url: string | URL) =>
  NextResponse.redirect(url, { status: 302, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
const consentPage = (query: Record<string, string>) => new URL(`/oauth/consent?${new URLSearchParams(query)}`, publicOrigin())

/** Checks an app's request, puts it in an encrypted cookie and asks the user on the next page. */
export async function GET(request: NextRequest) {
  const limited = await rateLimitMiddleware(request, LIMIT)
  if (limited) return limited
  try {
    const parsed = await parseAuthorizationRequest(request.nextUrl.searchParams)
    if (parsed.kind === 'problem') return redirect(consentPage({ problem: parsed.problem }))
    if (parsed.kind === 'callback') return redirect(parsed.url)

    const response = redirect(consentPage({ r: parsed.request.id }))
    response.cookies.set(requestCookie(parsed.request.id), parsed.sealed, {
      httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/oauth', maxAge: REQUEST_TTL_SECONDS,
    })
    return response
  } catch (error) {
    logFailure('authorization', error)
    return redirect(consentPage({ problem: 'server' }))
  }
}

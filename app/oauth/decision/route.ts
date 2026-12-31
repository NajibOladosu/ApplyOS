import { NextResponse, type NextRequest } from 'next/server'
import { rateLimitMiddleware } from '@/lib/middleware/rate-limit'
import { callbackUrl, isConsentToken, isRequestId, openRequest, requestCookie } from '@/lib/mcp/authorization'
import { isSameOrigin, logFailure, mediaType, readText } from '@/lib/mcp/http'
import { mcpResource } from '@/lib/mcp/origin'
import { covers, isAccessLevel } from '@/lib/mcp/scopes'
import { createCode } from '@/lib/mcp/store'
import { createClient } from '@/shared/db/supabase/server'

export const dynamic = 'force-dynamic'

const LIMIT = { maxRequests: 30, windowMs: 15 * 60 * 1000, message: 'Too many attempts. Try again later.' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const EXPIRED = 'This request has expired. Go back to the app and connect ApplyOS again.'

/**
 * Records the answer given on the consent page. It returns the app's callback
 * instead of redirecting, because the content security policy keeps forms on
 * this site.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request) || mediaType(request) !== 'application/json') return reply({ error: 'Not allowed.' }, 403)
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return reply({ error: 'You are signed out. Reload this page to sign in.' }, 401)
    const limited = await rateLimitMiddleware(request, LIMIT, async () => user.id)
    if (limited) return limited

    const body = JSON.parse(await readText(request, 4096) || 'null') as Record<string, unknown> | null
    const id = body?.request
    if (!isRequestId(id)) return reply({ error: EXPIRED }, 400)
    const pending = openRequest(id, request.cookies.get(requestCookie(id))?.value)
    if (!pending) return reply({ error: EXPIRED }, 400)
    if (typeof body?.token !== 'string' || !isConsentToken(id, user.id, body.token)) {
      return reply({ error: 'You are now signed in with a different account. Reload this page to check it.' }, 409)
    }

    let redirectTo: string
    if (body.allow === true) {
      if (!user.email_confirmed_at) return reply({ error: 'Verify your email address first.' }, 403)
      if (!isAccessLevel(body.access) || !covers(pending.access, body.access)) return reply({ error: 'Choose what the app may do.' }, 400)
      const code = await createCode({
        clientId: pending.clientId, userId: user.id, redirectUri: pending.redirectUri, codeChallenge: pending.codeChallenge,
        access: body.access, resource: mcpResource(),
      })
      redirectTo = callbackUrl(pending, { code })
    } else {
      redirectTo = callbackUrl(pending, { error: 'access_denied', error_description: 'The user did not connect ApplyOS.' })
    }

    const response = reply({ redirectTo })
    response.cookies.set(requestCookie(id), '', { path: '/oauth', maxAge: 0 })
    return response
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: 'Not allowed.' }, 400)
    logFailure('decision', error)
    return reply({ error: 'ApplyOS could not save your answer. Try again.' }, 503)
  }
}

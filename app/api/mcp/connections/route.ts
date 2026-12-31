import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { rateLimitMiddleware, RATE_LIMITS } from '@/lib/middleware/rate-limit'
import { isSameOrigin, logFailure, readText } from '@/lib/mcp/http'
import { endSession } from '@/lib/mcp/sessions'
import { deleteGrant, listConnections } from '@/lib/mcp/store'
import { createClient } from '@/shared/db/supabase/server'

export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

async function currentUserId(): Promise<string | null> {
  const { data: { user } } = await (await createClient()).auth.getUser()
  return user?.id ?? null
}

/** The apps connected to the signed-in account. */
export async function GET(request: NextRequest) {
  try {
    const userId = await currentUserId()
    if (!userId) return reply({ error: 'Unauthorized' }, 401)
    return await rateLimitMiddleware(request, RATE_LIMITS.general, async () => userId)
      ?? reply({ connections: await listConnections(userId) })
  } catch (error) {
    logFailure('connection list', error)
    return reply({ error: 'Could not load connected apps. Please try again.' }, 503)
  }
}

/** Disconnects one app. Its tokens stop working at once. */
export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return reply({ error: 'Not allowed.' }, 403)
  try {
    const userId = await currentUserId()
    if (!userId) return reply({ error: 'Unauthorized' }, 401)
    const limited = await rateLimitMiddleware(request, RATE_LIMITS.general, async () => userId)
    if (limited) return limited
    const input = z.strictObject({ id: z.uuid() }).safeParse(await readText(request, 1024).then((text) => JSON.parse(text ?? 'null')).catch(() => null))
    if (!input.success) return reply({ error: 'Choose an app to disconnect.' }, 400)
    await endSession(await deleteGrant(input.data.id, userId))
    return reply({ connections: await listConnections(userId) })
  } catch (error) {
    logFailure('disconnect', error)
    return reply({ error: 'Could not disconnect the app. Please try again.' }, 503)
  }
}

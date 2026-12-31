import { NextRequest, NextResponse } from 'next/server'
import { rateLimitMiddleware, RATE_LIMITS } from '@/lib/middleware/rate-limit'

export const dynamic = 'force-dynamic'

/**
 * GET /api/mcp/config
 *
 * Public sign-in configuration for the ApplyOS MCP server (see mcp/README.md).
 * It returns the Supabase URL and anon key, which every page of the web app
 * already ships to browsers. Neither grants access to user data: RLS requires a
 * signed-in user's token. Never add server-side secrets to this response.
 */
export async function GET(request: NextRequest) {
  const rateLimitResponse = await rateLimitMiddleware(request, RATE_LIMITS.general)
  if (rateLimitResponse) return rateLimitResponse

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.json({ error: 'Sign-in is not configured on this server.' }, { status: 503 })
  }

  return NextResponse.json(
    { version: 1, supabaseUrl, supabaseAnonKey },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

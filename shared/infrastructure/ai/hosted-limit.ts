import 'server-only'
import { NextResponse } from 'next/server'
import { AI_ERROR_CODES, formatWait, type AIErrorBody } from '@/lib/ai-errors'
import { AIConnectionError } from '@/shared/infrastructure/ai/connections'
import { AIRateLimitError } from '@/shared/infrastructure/ai/model-manager'

/** ApplyOS's own Gemini allowance ran out, as opposed to Google being busy or a user's key failing. */
export function isHostedAILimit(error: unknown): error is AIRateLimitError {
  return error instanceof AIRateLimitError && error.reason !== 'overloaded'
}

/**
 * Errors that end every remaining AI call in the same request, so loops must
 * stop on them instead of moving to the next item.
 */
export function stopsAIWork(error: unknown): boolean {
  return error instanceof AIRateLimitError || error instanceof AIConnectionError
}

/** The coded body for errors with a known cause; null for anything else. */
export function aiErrorBody(error: unknown): AIErrorBody | null {
  if (error instanceof AIRateLimitError) {
    const retryAfter = Math.max(1, Math.ceil((error.nextAvailableTime - Date.now()) / 1000))
    return isHostedAILimit(error)
      ? {
          error: `ApplyOS's shared AI allowance is used up for now. Try again in ${formatWait(retryAfter)}, or continue with your own AI agent (applyos.io/mcp).`,
          code: AI_ERROR_CODES.hostedLimit,
          retryAfter,
        }
      : {
          error: `The AI service is busy right now. Try again in ${formatWait(retryAfter)}.`,
          code: AI_ERROR_CODES.busy,
          retryAfter,
        }
  }
  if (error instanceof AIConnectionError) {
    return { error: error.message, code: AI_ERROR_CODES.connection }
  }
  return null
}

/** `extra` carries work that finished before the limit, so the client can keep it. */
export function aiErrorResponse(error: unknown, extra: Record<string, unknown> = {}): NextResponse | null {
  const body = aiErrorBody(error)
  if (!body) return null
  return NextResponse.json({ ...extra, ...body }, {
    status: body.code === AI_ERROR_CODES.hostedLimit ? 429 : 503,
    headers: body.retryAfter ? { 'Retry-After': String(body.retryAfter) } : undefined,
  })
}

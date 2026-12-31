/** Codes that tell clients why an AI request was refused. Shared by routes and UI. */
export const AI_ERROR_CODES = {
  /** ApplyOS's own Gemini allowance is used up. The only case that offers an agent handoff. */
  hostedLimit: 'HOSTED_AI_LIMIT',
  /** Google is overloaded; the allowance is untouched. */
  busy: 'HOSTED_AI_BUSY',
  /** The user's own provider connection failed. */
  connection: 'AI_CONNECTION',
  /** ApplyOS's per-user request throttle. */
  throttle: 'APP_RATE_LIMIT',
} as const

export type AIErrorCode = (typeof AI_ERROR_CODES)[keyof typeof AI_ERROR_CODES]

export interface AIErrorBody {
  error: string
  code: AIErrorCode
  retryAfter?: number
}

/** "about 40 seconds", "about 12 minutes", "about 5 hours". */
export function formatWait(seconds: number): string {
  const [value, unit] =
    seconds < 90 ? [Math.ceil(seconds), 'second'] : seconds < 5400 ? [Math.round(seconds / 60), 'minute'] : [Math.round(seconds / 3600), 'hour']
  return `about ${value} ${unit}${value === 1 ? '' : 's'}`
}

export class HostedAILimitError extends Error {
  constructor(message: string, readonly retryAfter?: number) {
    super(message)
    this.name = 'HostedAILimitError'
  }
}

/** Recognises the coded body from a failed response, a stream event or a partial result. */
export function hostedLimitFrom(body: unknown): HostedAILimitError | null {
  const value = body as Partial<AIErrorBody> | null
  if (value?.code !== AI_ERROR_CODES.hostedLimit) return null
  return new HostedAILimitError(
    typeof value.error === 'string' ? value.error : "ApplyOS's shared AI allowance is used up for now.",
    typeof value.retryAfter === 'number' ? value.retryAfter : undefined,
  )
}

/** The error for a failed response, keeping the hosted limit distinguishable. */
export async function errorFromResponse(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null)
  return hostedLimitFrom(body) ?? new Error(typeof body?.error === 'string' && body.error ? body.error : fallback)
}

export type ErrorCode =
  | 'AUTH_REQUIRED'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'HOSTED_AI_LIMIT'
  | 'AI_UNAVAILABLE'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'SERVER_ERROR'
  | 'CONFIG'

/** An error whose message is safe and useful to show to the user and the model. */
export class ApplyOSError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'ApplyOSError'
  }
}

export const signInRequired = (reason = 'You are not signed in to ApplyOS.') =>
  new ApplyOSError(
    'AUTH_REQUIRED',
    `${reason} Ask the user to run "npx -y applyos-mcp login" in their own terminal, then try again. Never ask for their password.`,
  )

const SECRETS: RegExp[] = [
  /eyJ[\w-]+\.[\w-]+\.[\w-]*/g, // JWTs
  /\bBearer\s+[^\s"',]+/gi,
  /\b(?:sk|rk|pk|sb|re)[-_][\w-]{12,}/g, // provider and Supabase keys
  /\bAIza[\w-]{20,}/g, // Google API keys
  /([?&](?:token|key|apikey|access_token|refresh_token)=)[^&\s"']+/gi,
]

/** Last line of defence for text that came from a remote response. */
export function redact(text: string): string {
  return SECRETS.reduce(
    (value, pattern) => value.replace(pattern, (_match, prefix) => `${typeof prefix === 'string' ? prefix : ''}[redacted]`),
    text,
  )
}

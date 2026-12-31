import type { RateLimitReason } from './model-manager'

/**
 * How long Google says to leave a model alone, in seconds, as a string for
 * ModelManager. The SDK does not expose response headers; the delay and the
 * exhausted quota are in the structured `errorDetails` of a 429.
 */
export function retryAfterSeconds(error: unknown, reason: RateLimitReason, now = new Date()): string {
  const header = (error as { headers?: Record<string, string> } | null)?.headers?.['retry-after']
  if (header) return header
  if (reason === 'overloaded') return '120'

  const details = (error as { errorDetails?: unknown } | null)?.errorDetails
  const entries = Array.isArray(details) ? (details as Record<string, unknown>[]) : []

  // A daily quota also carries a short retryDelay, which would only hit the same wall again.
  const violations = entries.flatMap((entry) => (Array.isArray(entry?.violations) ? entry.violations : []))
  if (violations.some((violation) => /PerDay/i.test(String(violation?.quotaId ?? '')))) {
    return String(secondsUntilQuotaDay(now))
  }

  const delay = entries.map((entry) => /^(\d+(?:\.\d+)?)s$/.exec(String(entry?.retryDelay ?? ''))?.[1]).find(Boolean)
  return delay ? String(Math.max(1, Math.ceil(Number(delay)))) : '60'
}

/** Gemini's daily quotas reset at midnight Pacific time. */
function secondsUntilQuotaDay(now: Date): number {
  const [hours, minutes, seconds] = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(now).split(':').map(Number)
  return 86_400 - (hours * 3600 + minutes * 60 + seconds)
}

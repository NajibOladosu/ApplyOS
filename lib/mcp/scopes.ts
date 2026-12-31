import type { AccessLevel } from '@/mcp/src/config'

/** Each scope includes the ones before it, like APPLYOS_ACCESS in the local server. */
export const ACCESS_ORDER = ['read', 'draft', 'full'] as const satisfies readonly AccessLevel[]
export type { AccessLevel }

const SCOPE: Record<AccessLevel, string> = { read: 'applyos:read', draft: 'applyos:draft', full: 'applyos:write' }

export const SCOPES = ACCESS_ORDER.map((level) => SCOPE[level])

/** The scopes that a level covers, in the form used by OAuth messages. */
export const scopeFor = (level: AccessLevel) => SCOPES.slice(0, ACCESS_ORDER.indexOf(level) + 1).join(' ')

export const covers = (granted: AccessLevel, needed: AccessLevel) => ACCESS_ORDER.indexOf(granted) >= ACCESS_ORDER.indexOf(needed)

export const isAccessLevel = (value: unknown): value is AccessLevel => ACCESS_ORDER.includes(value as AccessLevel)

/** Returns null for a scope this server does not know. Asking for nothing means asking for everything; people can choose less. */
export function accessFromScope(scope: string | null): AccessLevel | null {
  // Some clients always add offline_access. Refresh tokens are issued anyway.
  const requested = (scope ?? '').split(' ').filter((item) => item && item !== 'offline_access')
  if (requested.length === 0) return 'full'
  if (requested.some((item) => !SCOPES.includes(item))) return null
  return [...ACCESS_ORDER].reverse().find((level) => requested.includes(SCOPE[level])) ?? null
}

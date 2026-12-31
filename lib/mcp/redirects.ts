/**
 * Where authorization codes may be sent. Anyone can register an app, so the
 * list holds only addresses that belong to known MCP clients, plus the user's
 * own computer.
 */
const HOSTED_CALLBACKS: Array<{ app: string; pattern: RegExp }> = [
  { app: 'Claude', pattern: /^https:\/\/claude\.(ai|com)\/api\/mcp\/auth_callback$/ },
  { app: 'ChatGPT', pattern: /^https:\/\/chatgpt\.com\/(connector_platform_oauth_redirect|connector\/oauth\/[\w-]{1,200})$/ },
  { app: 'VS Code', pattern: /^https:\/\/(insiders\.)?vscode\.dev\/redirect$/ },
  { app: 'Cursor', pattern: /^https:\/\/www\.cursor\.com\/agents\/mcp\/oauth\/callback$/ },
  { app: 'Cursor', pattern: /^cursor:\/\/anysphere\.cursor-mcp\/oauth\/callback$/ },
]
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(\/[\w./~%-]{0,300})?$/

export interface Destination {
  /** On the user's own computer, where any program could be listening. */
  local: boolean
  /** The app that owns the address. Unknown for local addresses. */
  app: string | null
  host: string
}

function loopback(uri: string): { host: string; path: string } | null {
  const match = LOOPBACK.exec(uri)
  if (!match || (match[2] && Number(match[2]) > 65_535)) return null
  return { host: match[1], path: match[3] ?? '/' }
}

export function describeRedirect(uri: string): Destination | null {
  if (loopback(uri)) return { local: true, app: null, host: new URL(uri).host }
  const known = HOSTED_CALLBACKS.find(({ pattern }) => pattern.test(uri))
  return known ? { local: false, app: known.app, host: new URL(uri).host } : null
}

export const isAllowedRedirect = (uri: unknown): uri is string => typeof uri === 'string' && describeRedirect(uri) !== null

/** Exact match, except that native apps pick a new loopback port for every sign-in (RFC 8252, section 7.3). */
export function matchesRegistered(uri: string, registered: string[]): boolean {
  const local = loopback(uri)
  return registered.some((candidate) => {
    if (!local) return candidate === uri
    const other = loopback(candidate)
    return other !== null && other.host === local.host && other.path === local.path
  })
}

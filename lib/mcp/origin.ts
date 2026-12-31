import 'server-only'

export const MCP_PATH = '/api/mcp'

/**
 * The one public address of this deployment. OAuth metadata, the token
 * audience and calls back into the app all use it, never the Host header.
 */
export function publicOrigin(): string {
  const { VERCEL_ENV, VERCEL_BRANCH_URL, VERCEL_URL, NEXT_PUBLIC_APP_URL } = process.env
  // Previews get their own address, so they can never issue tokens for production.
  if (VERCEL_ENV === 'preview') {
    const host = VERCEL_BRANCH_URL || VERCEL_URL
    if (host) return `https://${host}`
  }
  if (!NEXT_PUBLIC_APP_URL) {
    if (process.env.NODE_ENV === 'production') throw new Error('NEXT_PUBLIC_APP_URL is not configured')
    return 'http://localhost:3000'
  }
  const url = new URL(NEXT_PUBLIC_APP_URL)
  if (url.hostname === 'applyos.io') url.hostname = 'www.applyos.io'
  return url.origin
}

/** The identifier that tokens are bound to. Clients enter exactly this URL. */
export const mcpResource = () => `${publicOrigin()}${MCP_PATH}`
export const resourceMetadataUrl = () => `${publicOrigin()}/.well-known/oauth-protected-resource${MCP_PATH}`

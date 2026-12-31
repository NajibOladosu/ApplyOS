import { metadataJson, preflight } from '@/lib/mcp/http'
import { mcpResource, publicOrigin } from '@/lib/mcp/origin'
import { SCOPES } from '@/lib/mcp/scopes'

export const dynamic = 'force-dynamic'
export const OPTIONS = preflight

/** Protected resource metadata (RFC 9728). Also served below at the path derived from the MCP URL. */
export function GET() {
  return metadataJson({
    resource: mcpResource(),
    authorization_servers: [publicOrigin()],
    scopes_supported: SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'ApplyOS',
    resource_documentation: `${publicOrigin()}/mcp`,
    resource_policy_uri: `${publicOrigin()}/privacy`,
    resource_tos_uri: `${publicOrigin()}/terms`,
  })
}

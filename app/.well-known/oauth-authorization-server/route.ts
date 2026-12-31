import { metadataJson, preflight } from '@/lib/mcp/http'
import { publicOrigin } from '@/lib/mcp/origin'
import { SCOPES } from '@/lib/mcp/scopes'

export const dynamic = 'force-dynamic'
export const OPTIONS = preflight

/** Authorization server metadata (RFC 8414). */
export function GET() {
  const issuer = publicOrigin()
  return metadataJson({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    revocation_endpoint: `${issuer}/api/oauth/revoke`,
    scopes_supported: SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${issuer}/mcp`,
    op_policy_uri: `${issuer}/privacy`,
    op_tos_uri: `${issuer}/terms`,
  })
}

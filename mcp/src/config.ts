import { homedir } from 'node:os'
import path from 'node:path'
import { ApplyOSError } from './errors.ts'

export const DEFAULT_APP_URL = 'https://www.applyos.io'

/** What tools may do. Each level includes the previous one. */
export const ACCESS_LEVELS = ['read', 'draft', 'full'] as const
export type AccessLevel = (typeof ACCESS_LEVELS)[number]

export const TOOLSETS = ['account', 'applications', 'documents', 'resumes', 'questions', 'profile', 'interviews'] as const
export type Toolset = (typeof TOOLSETS)[number]

export interface Config {
  appUrl: string
  configDir: string
  filesDir: string | null
  access: AccessLevel
  toolsets: ReadonlySet<Toolset>
  /** Set only for self-hosted deployments without the discovery endpoint. */
  supabaseOverride: SupabaseSettings | null
}

export interface SupabaseSettings {
  supabaseUrl: string
  supabaseAnonKey: string
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Credentials are sent to this origin, so plain HTTP is allowed only on this machine. */
export function secureOrigin(value: string, name: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ApplyOSError('CONFIG', `${name} is not a valid URL.`)
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
  if (!secure || url.username || url.password) {
    throw new ApplyOSError('CONFIG', `${name} must be an https:// URL (http:// is allowed only for localhost).`)
  }
  return url.origin
}

function defaultConfigDir(env: NodeJS.ProcessEnv): string {
  if (env.APPLYOS_CONFIG_DIR) return path.resolve(env.APPLYOS_CONFIG_DIR)
  if (process.platform === 'win32' && env.APPDATA) return path.join(env.APPDATA, 'applyos-mcp')
  return path.join(env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'applyos-mcp')
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const access = (env.APPLYOS_ACCESS || 'full') as AccessLevel
  if (!ACCESS_LEVELS.includes(access)) {
    throw new ApplyOSError('CONFIG', `APPLYOS_ACCESS must be one of: ${ACCESS_LEVELS.join(', ')}.`)
  }

  const requested = (env.APPLYOS_TOOLSETS || TOOLSETS.join(',')).split(',').map((name) => name.trim()).filter(Boolean)
  const unknown = requested.filter((name) => !TOOLSETS.includes(name as Toolset))
  if (unknown.length > 0) {
    throw new ApplyOSError('CONFIG', `APPLYOS_TOOLSETS has unknown entries: ${unknown.join(', ')}. Use: ${TOOLSETS.join(', ')}.`)
  }

  const { APPLYOS_SUPABASE_URL: supabaseUrl, APPLYOS_SUPABASE_ANON_KEY: supabaseAnonKey } = env
  if (Boolean(supabaseUrl) !== Boolean(supabaseAnonKey)) {
    throw new ApplyOSError('CONFIG', 'Set both APPLYOS_SUPABASE_URL and APPLYOS_SUPABASE_ANON_KEY, or neither.')
  }

  return {
    appUrl: secureOrigin(env.APPLYOS_URL || DEFAULT_APP_URL, 'APPLYOS_URL'),
    configDir: defaultConfigDir(env),
    filesDir: env.APPLYOS_FILES_DIR ? path.resolve(env.APPLYOS_FILES_DIR) : null,
    access,
    toolsets: new Set(requested as Toolset[]),
    supabaseOverride: supabaseUrl && supabaseAnonKey
      ? { supabaseUrl: secureOrigin(supabaseUrl, 'APPLYOS_SUPABASE_URL'), supabaseAnonKey }
      : null,
  }
}

/** Finds where to sign in. The response contains only values the web app already ships to browsers. */
export async function resolveSupabase(config: Config): Promise<SupabaseSettings> {
  if (config.supabaseOverride) return config.supabaseOverride

  const endpoint = `${config.appUrl}/api/mcp/config`
  let response: Response
  try {
    response = await fetch(endpoint, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
  } catch {
    throw new ApplyOSError('NETWORK', `Could not reach ${config.appUrl}. Check your connection and APPLYOS_URL.`)
  }
  const body = (await response.json().catch(() => null)) as Partial<SupabaseSettings> | null
  if (!response.ok || typeof body?.supabaseUrl !== 'string' || typeof body.supabaseAnonKey !== 'string') {
    throw new ApplyOSError(
      'CONFIG',
      `${config.appUrl} does not offer MCP sign-in (HTTP ${response.status} from /api/mcp/config). ` +
        'This deployment may predate MCP support, or APPLYOS_URL may not be its canonical address.',
    )
  }
  return {
    supabaseUrl: secureOrigin(body.supabaseUrl, 'The Supabase URL returned by ApplyOS'),
    supabaseAnonKey: body.supabaseAnonKey,
  }
}

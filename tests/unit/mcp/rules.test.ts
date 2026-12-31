// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { open, seal, sign, verifySignature } from '@/lib/mcp/crypto'
import { publicOrigin } from '@/lib/mcp/origin'
import { describeRedirect, isAllowedRedirect, matchesRegistered } from '@/lib/mcp/redirects'
import { accessFromScope, scopeFor } from '@/lib/mcp/scopes'
import { safeReturnTo } from '@/lib/security/return-to'

beforeEach(() => vi.stubEnv('AI_CONNECTION_ENCRYPTION_KEY', randomBytes(32).toString('base64')))
afterEach(() => vi.unstubAllEnvs())

describe('callback addresses', () => {
  it.each([
    'https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback', 'http://localhost/callback', 'http://localhost:54321/callback',
    'http://127.0.0.1:33418', 'http://[::1]:8080/oauth/callback', 'https://chatgpt.com/connector_platform_oauth_redirect', 'https://chatgpt.com/connector/oauth/abc_123',
    'https://vscode.dev/redirect', 'cursor://anysphere.cursor-mcp/oauth/callback',
  ])('allows %s', (uri) => expect(isAllowedRedirect(uri)).toBe(true))

  it.each([
    'https://claude.ai/api/mcp/auth_callback/', 'https://claude.ai/api/mcp/auth_callback?next=x', 'https://claude.ai/other', 'https://claude.ai@evil.example/api/mcp/auth_callback',
    'http://claude.ai/api/mcp/auth_callback', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'https://localhost/callback', 'http://localhost.evil.example/cb',
    'http://user@localhost/cb', 'http://localhost:99999/cb', 'http://localhost/cb#fragment', 'http://localhost/cb?x=1', 'http://127.0.0.2/cb', 'http://localhost\\@evil.example/',
    'javascript:alert(1)', 'data:text/html,x', 'myapp://callback', 'https://claude.ai/api/mcp/auth_callback\n', '', null, 5,
  ])('refuses %j', (uri) => expect(isAllowedRedirect(uri)).toBe(false))

  it('ignores only the port, and only on this computer', () => {
    expect(matchesRegistered('http://localhost:2/cb', ['http://localhost:1/cb'])).toBe(true)
    expect(matchesRegistered('http://localhost:2/other', ['http://localhost:1/cb'])).toBe(false)
    expect(matchesRegistered('http://127.0.0.1:2/cb', ['http://localhost:1/cb'])).toBe(false)
    expect(matchesRegistered('https://claude.com/api/mcp/auth_callback', ['https://claude.ai/api/mcp/auth_callback'])).toBe(false)
  })

  it('tells people where they are going', () => {
    expect(describeRedirect('https://claude.ai/api/mcp/auth_callback')).toEqual({ local: false, app: 'Claude', host: 'claude.ai' })
    expect(describeRedirect('http://127.0.0.1:5000/cb')).toEqual({ local: true, app: null, host: '127.0.0.1:5000' })
  })
})

describe('scopes', () => {
  it('maps each scope to a level that includes the lower ones', () => {
    expect(accessFromScope('applyos:read')).toBe('read')
    expect(accessFromScope('applyos:draft offline_access')).toBe('draft')
    expect(accessFromScope('applyos:write')).toBe('full')
    expect(accessFromScope(null)).toBe('full')
    expect(accessFromScope('applyos:read admin')).toBeNull()
    expect(scopeFor('draft')).toBe('applyos:read applyos:draft')
  })
})

describe('sealed data', () => {
  it('opens only unchanged, for the same purpose and owner', () => {
    const sealed = seal('supabase-session', { token: 'secret' }, 'grant:user')
    expect(sealed).not.toContain('secret')
    expect(open('supabase-session', sealed, 'grant:user')).toEqual({ token: 'secret' })
    expect(open('supabase-session', sealed, 'grant:other')).toBeNull()
    expect(open('authorization-request', sealed, 'grant:user')).toBeNull()
    expect(open('supabase-session', `${sealed.slice(0, -2)}AA`, 'grant:user')).toBeNull()
    expect(open('supabase-session', '', 'grant:user')).toBeNull()
    vi.stubEnv('AI_CONNECTION_ENCRYPTION_KEY', randomBytes(32).toString('base64'))
    expect(open('supabase-session', sealed, 'grant:user')).toBeNull()
  })

  it('refuses to work without a proper key', () => {
    vi.stubEnv('AI_CONNECTION_ENCRYPTION_KEY', 'short')
    expect(() => seal('consent', 1, '')).toThrow('not configured')
  })

  it('verifies signatures', () => {
    const signature = sign('consent', 'request:user')
    expect(verifySignature('consent', 'request:user', signature)).toBe(true)
    expect(verifySignature('consent', 'request:other', signature)).toBe(false)
    expect(verifySignature('consent', 'request:user', '')).toBe(false)
  })
})

describe('public address', () => {
  it.each([
    [{ NEXT_PUBLIC_APP_URL: 'https://applyos.io' }, 'https://www.applyos.io'],
    [{ NEXT_PUBLIC_APP_URL: 'https://www.applyos.io/' }, 'https://www.applyos.io'],
    [{ NEXT_PUBLIC_APP_URL: 'https://www.applyos.io', VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'branch.vercel.app' }, 'https://branch.vercel.app'],
    [{ NEXT_PUBLIC_APP_URL: 'https://www.applyos.io', VERCEL_ENV: 'production', VERCEL_BRANCH_URL: 'branch.vercel.app' }, 'https://www.applyos.io'],
  ])('uses %j', (env, expected) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
    expect(publicOrigin()).toBe(expected)
  })

  it('fails in production when it is not configured', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => publicOrigin()).toThrow('NEXT_PUBLIC_APP_URL')
  })
})

describe('return addresses after sign-in', () => {
  it.each(['/dashboard', '/oauth/consent?r=abc', '/applications?tab=1#notes'])('keeps %s', (path) => expect(safeReturnTo(path)).toBe(path))
  it.each(['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', '\\\\evil.example', '/.//evil.example', 'dashboard', 'javascript:alert(1)', '', null, undefined])(
    'refuses %j', (path) => expect(safeReturnTo(path)).toBeNull())
})

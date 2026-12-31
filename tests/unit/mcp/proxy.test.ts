// @vitest-environment node
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getUser = vi.fn()
vi.mock('@supabase/ssr', () => ({ createServerClient: () => ({ auth: { getUser } }) }))
const { proxy } = await import('@/proxy')

const HOST = 'https://www.applyos.io'
const send = (path: string, init: ConstructorParameters<typeof NextRequest>[1] = {}) =>
  proxy(new NextRequest(`${HOST}${path}`, { ...init, headers: { host: 'www.applyos.io', ...(init?.headers as Record<string, string>) } }))
const signedIn = (is: boolean) => getUser.mockResolvedValue({ data: { user: is ? { id: 'user' } : null } })

beforeEach(() => { getUser.mockReset(); signedIn(false) })

describe('proxy', () => {
  it.each([
    '/api/mcp', '/api/oauth/register', '/api/oauth/token', '/api/oauth/revoke', '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp',
    '/.well-known/openai-apps-challenge',
  ])('leaves %s to its own handler, without looking at the browser session', async (path) => {
    for (const method of ['GET', 'POST', 'OPTIONS']) {
      const response = await send(path, { method, headers: { origin: 'https://claude.ai', cookie: 'sb-x-auth-token=y' } })
      expect(response.headers.get('x-middleware-next')).toBe('1')
      expect(response.headers.get('set-cookie')).toBeNull()
      expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    }
    expect(getUser).not.toHaveBeenCalled()
  })

  it('keeps the origin allowlist and session lookup for the other API routes', async () => {
    const preflight = await send('/api/mcp/connections', { method: 'OPTIONS', headers: { origin: 'https://claude.ai' } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
    await send('/api/mcp/connections')
    expect(getUser).toHaveBeenCalledOnce()
  })

  it('lets signed-out people reach the consent page and sends no referrer from it', async () => {
    const response = await send('/oauth/consent?r=abc')
    expect(response.headers.get('x-middleware-next')).toBe('1')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  it('returns signed-in people from the login page only to paths of this site', async () => {
    signedIn(true)
    const target = async (returnTo: string) => (await send(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`)).headers.get('location')
    expect(await target('/oauth/consent?r=abc')).toBe(`${HOST}/oauth/consent?r=abc`)
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', 'javascript:alert(1)']) {
      expect(new URL((await target(bad))!).origin, bad).toBe(HOST)
    }
  })

  it('still protects the signed-in pages', async () => {
    expect((await send('/settings?tab=ai')).headers.get('location')).toBe(`${HOST}/auth/login?returnTo=${encodeURIComponent('/settings?tab=ai')}`)
  })
})

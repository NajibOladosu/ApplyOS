import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  authorization: null as string | null,
  cookieClient: { kind: 'cookie' },
  bearerClient: { kind: 'bearer' },
  createBearer: vi.fn(),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: () => {} }),
  headers: async () => new Headers(mocks.authorization ? { authorization: mocks.authorization } : {}),
}))
vi.mock('@supabase/ssr', () => ({ createServerClient: () => mocks.cookieClient }))
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createBearer }))

import { createClient } from '@/shared/db/supabase/server'

beforeEach(() => {
  mocks.authorization = null
  mocks.createBearer.mockReturnValue(mocks.bearerClient)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key')
})

describe('server Supabase client authentication', () => {
  it('uses the session cookies when no Authorization header is present', async () => {
    expect(await createClient()).toBe(mocks.cookieClient)
    expect(mocks.createBearer).not.toHaveBeenCalled()
  })

  it('uses a user access token with the anon key, so RLS still applies', async () => {
    mocks.authorization = 'Bearer header.payload.signature'
    expect(await createClient()).toBe(mocks.bearerClient)
    expect(mocks.createBearer).toHaveBeenCalledWith(
      'https://project.supabase.co',
      'anon-key',
      expect.objectContaining({ global: { headers: { Authorization: 'Bearer header.payload.signature' } } }),
    )
  })

  it.each(['Bearer cron-secret-value', 'Basic abc', 'Bearer a.b', 'Bearer a.b.c extra'])(
    'does not forward a non-session credential (%s)',
    async (value) => {
      mocks.authorization = value
      expect(await createClient()).toBe(mocks.cookieClient)
      expect(mocks.createBearer).not.toHaveBeenCalled()
    },
  )
})

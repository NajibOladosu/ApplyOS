import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ generate: vi.fn(), resolve: vi.fn(), userText: vi.fn(), audio: vi.fn() }))

vi.mock('@/shared/infrastructure/ai/connections', () => ({
  AIConnectionError: class AIConnectionError extends Error {},
  isAIConfigured: async () => true,
  resolveAISource: mocks.resolve,
}))
vi.mock('@/shared/infrastructure/ai/client', () => ({
  isGeminiConfigured: () => true,
  getGenerativeModel: () => ({ generateContent: mocks.generate }),
  getGeminiClient: () => ({ getGenerativeModel: () => ({ generateContent: mocks.audio }) }),
}))
vi.mock('@/shared/infrastructure/ai/providers', () => ({ generateUserText: mocks.userText }))

import { callGeminiWithFallback, generateAnswer, generateCoverLetter } from '@/shared/infrastructure/ai'
import { transcribeAudio } from '@/shared/infrastructure/ai-audio'
import { AIConnectionError } from '@/shared/infrastructure/ai/connections'
import { aiErrorResponse, stopsAIWork } from '@/shared/infrastructure/ai/hosted-limit'
import ModelManager from '@/shared/infrastructure/ai/model-manager'
import { retryAfterSeconds } from '@/shared/infrastructure/ai/retry-after'

const googleError = (status: number, message: string, errorDetails?: unknown[]) =>
  Object.assign(new Error(`[GoogleGenerativeAI Error]: [${status}] ${message}`), { status, errorDetails })
const DAILY = [
  { violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
  { retryDelay: '31s' },
]
const caught = (work: Promise<unknown>) => work.then(() => { throw new Error('expected a failure') }, (error: unknown) => error)

beforeEach(() => {
  ModelManager.resetAll()
  mocks.resolve.mockResolvedValue({ source: 'applyos', apiKey: null })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  mocks.generate.mockReset()
  mocks.audio.mockReset()
  mocks.userText.mockReset()
  vi.restoreAllMocks()
})

describe('when Gemini refuses the hosted key', () => {
  it('reports the hosted limit at once and does not call Google again while it lasts', async () => {
    mocks.generate.mockRejectedValue(googleError(429, 'You exceeded your current quota', DAILY))
    const response = aiErrorResponse(await caught(callGeminiWithFallback('hello', 'MEDIUM')))!
    const body = await response.json()
    expect(response.status).toBe(429)
    expect(body.code).toBe('HOSTED_AI_LIMIT')
    expect(Number(response.headers.get('Retry-After'))).toBe(body.retryAfter)

    const calls = mocks.generate.mock.calls.length
    await caught(callGeminiWithFallback('hello', 'MEDIUM'))
    expect(mocks.generate).toHaveBeenCalledTimes(calls)
  })

  it('does not call an overloaded service a used-up allowance', async () => {
    mocks.generate.mockRejectedValue(googleError(503, 'The model is overloaded'))
    const response = aiErrorResponse(await caught(callGeminiWithFallback('hello', 'MEDIUM')))!
    expect(response.status).toBe(503)
    expect((await response.json()).code).toBe('HOSTED_AI_BUSY')
  })

  it('stops transcription after one request', async () => {
    mocks.audio.mockRejectedValue(googleError(429, 'quota', DAILY))
    const response = aiErrorResponse(await caught(transcribeAudio(Buffer.from('sound').toString('base64'), { mimeType: 'audio/wav' })))!
    expect((await response.json()).code).toBe('HOSTED_AI_LIMIT')
    expect(mocks.audio).toHaveBeenCalledTimes(1)
  })
})

describe('when something else fails', () => {
  it('names the user\'s own connection and never spends the hosted allowance', async () => {
    mocks.resolve.mockResolvedValue({ source: 'claude', apiKey: 'user-key' })
    mocks.userText.mockRejectedValue(new AIConnectionError('Your Claude connection failed.'))
    const error = await caught(callGeminiWithFallback('hello'))
    const response = aiErrorResponse(error)!
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Your Claude connection failed.', code: 'AI_CONNECTION' })
    expect(stopsAIWork(error)).toBe(true)
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it('leaves unknown errors to the caller', () => {
    expect(aiErrorResponse(new Error('boom'))).toBeNull()
    expect(stopsAIWork(new Error('boom'))).toBe(false)
  })

  it('never returns a failure message as if it were written content', async () => {
    mocks.generate.mockRejectedValue(googleError(400, 'Bad request'))
    await expect(generateAnswer('Why us?', {})).rejects.toThrow('Failed to generate the answer')
    await expect(generateCoverLetter('Engineer', 'Acme', {})).rejects.toThrow()
  })
})

describe('retryAfterSeconds', () => {
  it.each([
    ['a daily quota waits for midnight Pacific time', DAILY, 'quota', '2026-07-01T06:00:00Z', '3600'],
    ['a short quota uses the delay from Google', [{ retryDelay: '31.2s' }], 'quota', '2026-07-01T06:00:00Z', '32'],
    ['no details fall back to a minute', undefined, 'quota', '2026-07-01T06:00:00Z', '60'],
    ['an overload uses a fixed pause', DAILY, 'overloaded', '2026-07-01T06:00:00Z', '120'],
  ] as const)('%s', (_name, details, reason, now, expected) => {
    expect(retryAfterSeconds(googleError(429, 'x', details as unknown[]), reason, new Date(now))).toBe(expected)
  })
})

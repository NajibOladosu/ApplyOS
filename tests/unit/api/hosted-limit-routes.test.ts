import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  generateAnswer: vi.fn(),
  parseDocument: vi.fn(),
  tables: {} as Record<string, Record<string, unknown>[]>,
  updates: [] as { table: string; values: Record<string, unknown> }[],
}))

/** A small query builder over `mocks.tables` that applies `eq` filters and records updates. */
vi.mock('@/shared/db/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
    from: (table: string) => {
      const filters: [string, unknown][] = []
      let values: Record<string, unknown> | null = null
      const run = () => {
        const rows = (mocks.tables[table] ?? []).filter((row) => filters.every(([key, value]) => row[key] === value))
        if (values) {
          mocks.updates.push({ table, values })
          rows.forEach((row) => Object.assign(row, values))
        }
        // Copies, as from a real database: a route must not see its own updates in rows it read earlier.
        return rows.map((row) => ({ ...row }))
      }
      const query = {
        select: () => query,
        in: () => query,
        order: () => query,
        eq: (key: string, value: unknown) => { filters.push([key, value]); return query },
        update: (next: Record<string, unknown>) => { values = next; return query },
        single: async () => ({ data: run()[0] ?? null, error: null }),
        then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(resolve),
      }
      return query
    },
  }),
}))
vi.mock('@/lib/middleware/rate-limit', () => ({ rateLimitMiddleware: async () => null, RATE_LIMITS: { ai: {} } }))
vi.mock('@/shared/infrastructure/ai', () => ({ generateAnswer: mocks.generateAnswer, parseDocument: mocks.parseDocument }))
vi.mock('@/shared/infrastructure/ai/connections', () => ({
  AIConnectionError: class AIConnectionError extends Error {},
  isAIConfigured: async () => true,
  withAIUser: (_id: string, work: () => unknown) => work(),
}))
vi.mock('@/modules/documents/services/document.service', () => ({
  getAnalyzedDocuments: async () => [],
  buildContextFromDocument: () => ({}),
}))

import { POST as reprocess } from '@/app/api/documents/reprocess/route'
import { POST as regenerate } from '@/app/api/questions/regenerate/route'
import { POST as regenerateStream } from '@/app/api/questions/regenerate/stream/route'
import { AIRateLimitError } from '@/shared/infrastructure/ai/model-manager'

const limit = () => new AIRateLimitError(Date.now() + 600_000, true)
const post = (body: unknown) => new NextRequest('http://localhost/api', { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  mocks.updates.length = 0
  mocks.generateAnswer.mockReset()
  mocks.parseDocument.mockReset()
  mocks.tables = {
    applications: [{ id: 'app-1', user_id: 'user-1', job_description: 'A job' }],
    questions: ['q1', 'q2', 'q3'].map((id) => ({ id, application_id: 'app-1', question_text: id, ai_answer: null })),
    documents: [{
      id: 'doc-1', user_id: 'user-1', file_url: 'https://files.example/doc.txt', extracted_text: 'Resume text',
      analysis_status: 'success', analysis_error: null, parsed_data: { skills: {} },
    }],
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('answering every question', () => {
  it('stops at the limit and returns the answers that were saved', async () => {
    mocks.generateAnswer.mockResolvedValueOnce('First answer').mockRejectedValue(limit())
    const response = await regenerate(post({ applicationId: 'app-1' }))
    const body = await response.json()
    expect(response.status).toBe(429)
    expect(body).toMatchObject({ code: 'HOSTED_AI_LIMIT', questions: [{ id: 'q1', ai_answer: 'First answer' }] })
    expect(mocks.generateAnswer).toHaveBeenCalledTimes(2)
    expect(mocks.tables.questions.map((row) => row.ai_answer)).toEqual(['First answer', null, null])
  })

  it('sends the limit through the stream once, then ends it', async () => {
    mocks.generateAnswer.mockResolvedValueOnce('First answer').mockRejectedValue(limit())
    const text = await (await regenerateStream(post({ applicationId: 'app-1' }))).text()
    const events = text.trim().split('\n\n').map((block) => {
      const [event, data] = block.split('\n')
      return { event: event.slice(7), data: JSON.parse(data.slice(6)) }
    })
    expect(events.map(({ event }) => event)).toEqual(['start', 'answer', 'error', 'done'])
    expect(events[2].data).toMatchObject({ code: 'HOSTED_AI_LIMIT', questionId: 'q2', retryAfter: expect.any(Number) })
    expect(events[3].data).toEqual({ successCount: 1, total: 3 })
  })

  it('keeps going after an ordinary failure and hides its details', async () => {
    mocks.generateAnswer.mockRejectedValueOnce(new Error('internal detail')).mockResolvedValue('Answer')
    const text = await (await regenerateStream(post({ applicationId: 'app-1' }))).text()
    expect(mocks.generateAnswer).toHaveBeenCalledTimes(3)
    expect(text).not.toContain('internal detail')
    expect(text).not.toContain('HOSTED_AI_LIMIT')
  })
})

describe('analyzing a document again', () => {
  it.each([
    ['an earlier analysis stays usable', { skills: {} }, 'success'],
    ['a document without one can be analyzed later', null, 'not_analyzed'],
  ])('does not leave the document waiting at the limit: %s', async (_name, parsed, status) => {
    Object.assign(mocks.tables.documents[0], { analysis_status: 'failed', parsed_data: parsed })
    mocks.parseDocument.mockRejectedValue(limit())
    const response = await reprocess(post({ id: 'doc-1' }))
    expect(response.status).toBe(429)
    expect((await response.json()).code).toBe('HOSTED_AI_LIMIT')
    expect(mocks.updates[0].values.analysis_status).toBe('pending')
    expect(mocks.tables.documents[0]).toMatchObject({ analysis_status: status, analysis_error: null, parsed_data: parsed })
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

type Turn = { turn_number: number; speaker: string; content: string; metadata?: Record<string, unknown> }

const mocks = vi.hoisted(() => ({
  turns: [] as Turn[],
  updates: [] as Record<string, unknown>[],
  getQuestions: vi.fn(),
  supabase: null as unknown,
}))

vi.mock('@/shared/db/supabase/client', () => ({
  createClient: () => { throw new Error('route handlers must use the authenticated server client') },
}))
vi.mock('@/shared/db/supabase/server', () => ({ createClient: async () => mocks.supabase }))
vi.mock('@/lib/middleware/rate-limit', () => ({ rateLimitMiddleware: async () => null, RATE_LIMITS: { ai: {} } }))
vi.mock('@/shared/infrastructure/ai', () => ({
  callGeminiWithFallback: async (prompt: string) => prompt,
  generateInterviewQuestions: vi.fn(),
}))
vi.mock('@/shared/infrastructure/ai/connections', () => ({
  AIConnectionError: class AIConnectionError extends Error {},
  isAIConfigured: async () => true,
}))
vi.mock('@/modules/interviews/services/interview.service', () => ({
  getQuestionsForSession: mocks.getQuestions,
  getInterviewSession: async () => ({ id: 'session-1', user_id: 'user-1', session_type: 'behavioral', difficulty: 'medium' }),
  updateInterviewSession: async (_id: string, updates: Record<string, unknown>) => { mocks.updates.push(updates) },
  createQuestionsForSession: vi.fn(),
}))

import { POST } from '@/app/api/interview/conversation/route'

const questions = [
  { id: 'q1', question_text: 'First question', question_category: 'other' },
  { id: 'q2', question_text: 'Second question', question_category: 'other' },
  { id: 'q3', question_text: 'Third question', question_category: 'other' },
]

async function converse(action: string, userResponse?: string) {
  const response = await POST(new NextRequest('http://localhost/api/interview/conversation', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'session-1', action, userResponse }),
  }))
  return { status: response.status, body: await response.json() }
}

beforeEach(() => {
  mocks.turns.length = 0
  mocks.updates.length = 0
  mocks.getQuestions.mockResolvedValue(questions)
  mocks.supabase = {
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
    from: () => ({
      // Each request must rebuild its state from the rows the previous one stored.
      select: () => ({ eq: () => ({ order: async () => ({ data: [...mocks.turns], error: null }) }) }),
      insert: (rows: Turn[]) => ({
        select: () => ({
          single: async () => {
            mocks.turns.push(rows[0])
            return { data: rows[0], error: null }
          },
        }),
      }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }
})

describe('POST /api/interview/conversation across requests', () => {
  it('advances through every question once and then concludes', async () => {
    expect((await converse('start')).body.type).toBe('introduction')
    expect(mocks.getQuestions).toHaveBeenCalledWith('session-1', mocks.supabase)

    const asked = []
    for (const reply of ['Ready', 'Answer one', 'Answer two']) {
      const { body } = await converse('respond', reply)
      asked.push([body.type, body.questionNumber, body.content.includes(questions[body.questionNumber - 1].question_text)])
    }
    expect(asked).toEqual([['question', 1, true], ['question', 2, true], ['question', 3, true]])

    const last = await converse('respond', 'Answer three')
    expect(last.body).toMatchObject({ type: 'conclusion', completed: true })
    expect(mocks.updates.at(-1)).toMatchObject({ status: 'completed' })
    expect(mocks.turns.map((turn) => turn.turn_number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('resumes instead of greeting twice', async () => {
    await converse('start')
    expect((await converse('start')).body).toMatchObject({ type: 'introduction', resumed: true })
    expect(mocks.turns).toHaveLength(1)
  })
})

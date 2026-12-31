import { describe, expect, it } from 'vitest'
import { matchAnswersToQuestions } from '@/modules/interviews/lib/match-answers'
import type { ConversationTurn, InterviewQuestion } from '@/types/database'

const questions = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }] as InterviewQuestion[]
const ai = (content: string, questionId?: string) =>
  ({ speaker: 'ai', content, metadata: questionId ? { questionId } : { type: 'introduction' } }) as unknown as ConversationTurn
const user = (content: string) => ({ speaker: 'user', content, metadata: null }) as unknown as ConversationTurn
const summary = (turns: ConversationTurn[]) =>
  matchAnswersToQuestions(questions, turns).map(({ question, turn }) => [question.id, turn.content])

describe('matchAnswersToQuestions', () => {
  it('ignores the reply to the introduction and joins follow-up replies', () => {
    expect(summary([
      ai('Hello, ready?'), user('Yes, ready'),
      ai('First?', 'q1'), user('Short'), ai('Tell me more', 'q1'), user('More detail'),
      ai('Second?', 'q2'), user('Second answer'),
      ai('Thanks, goodbye'), user('Bye'),
    ])).toEqual([['q1', 'Short\n\nMore detail'], ['q2', 'Second answer']])
  })

  it('leaves out questions that were never answered', () => {
    expect(summary([ai('Second?', 'q2'), user('Only this one')])).toEqual([['q2', 'Only this one']])
  })

  it('matches by position when the transcript has no question IDs', () => {
    expect(summary([ai('Hi'), user('A'), ai('Next'), user('B')])).toEqual([['q1', 'A'], ['q2', 'B']])
  })
})

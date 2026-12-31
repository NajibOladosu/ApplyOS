import type { ConversationTurn, InterviewQuestion } from '@/types/database'

export interface MatchedAnswer {
  question: InterviewQuestion
  /** The first reply to the question, with any follow-up replies added to its content. */
  turn: ConversationTurn
}

/**
 * Pairs the candidate's replies with the questions they answer.
 *
 * Interviewer turns that ask something carry a questionId, so replies to the
 * introduction are skipped and follow-up replies join the original answer.
 * Transcripts without question IDs (realtime voice) are matched by position.
 */
export function matchAnswersToQuestions(
  questions: InterviewQuestion[],
  turns: ConversationTurn[]
): MatchedAnswer[] {
  const byId = new Map(questions.map((question) => [question.id, question]))
  const questionIdOf = (turn: ConversationTurn) => {
    const id = turn.speaker === 'ai' ? turn.metadata?.questionId : undefined
    return typeof id === 'string' && byId.has(id) ? id : null
  }

  if (!turns.some(questionIdOf)) {
    return turns
      .filter((turn) => turn.speaker === 'user')
      .slice(0, questions.length)
      .map((turn, index) => ({ question: questions[index], turn }))
  }

  const answers = new Map<string, ConversationTurn>()
  let current: string | null = null
  for (const turn of turns) {
    if (turn.speaker === 'ai') {
      current = questionIdOf(turn)
    } else if (current) {
      const first = answers.get(current)
      answers.set(current, first ? { ...first, content: `${first.content}\n\n${turn.content}` } : turn)
    }
  }
  return questions.flatMap((question) => {
    const turn = answers.get(question.id)
    return turn ? [{ question, turn }] : []
  })
}

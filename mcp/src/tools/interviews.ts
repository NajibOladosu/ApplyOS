import { z } from 'zod'
import { AI_TIMEOUT_MS, type Row } from '../api.js'
import { ApplyOSError } from '../errors.js'
import { AUDIO_TYPES } from '../files.js'
import { defineTool, id, type ToolContext } from '../tool.js'
import { requireApplication } from './shared.js'

const SESSION_COLUMNS = 'id,application_id,session_type,company_name,difficulty,status,total_questions,answered_questions,average_score,conversation_mode,started_at,completed_at'
const QUESTION_COLUMNS = 'id,question_order,question_text,question_category,difficulty,ideal_answer_outline,evaluation_criteria,estimated_duration_seconds'
/** The server accepts 15 MiB of base64, which is about 11 MB of audio. */
const MAX_AUDIO_BYTES = 11 * 1024 * 1024

const difficulty = z.enum(['easy', 'medium', 'hard'])
const questionCount = z.number().int().min(1).max(20).default(5)
const category = z.enum([
  'behavioral_leadership', 'behavioral_teamwork', 'behavioral_conflict', 'behavioral_failure', 'technical_coding',
  'technical_system_design', 'technical_algorithms', 'company_culture', 'company_values', 'resume_specific', 'other',
])
const answerText = z.string().trim().min(1).max(10_000)
const score = z.number().min(0).max(10)
const point = z.string().trim().min(1).max(1000)
const points = z.array(point).max(10)
const turns = z.array(z.strictObject({
  speaker: z.enum(['ai', 'user']).describe('"ai" is the interviewer, "user" the candidate.'),
  content: z.string().trim().min(1).max(10_000),
  questionId: z.uuid().optional().describe('On an interviewer turn that asks a question: that question\'s ID. Reports use it to match answers to questions.'),
})).min(1).max(50)
type Turn = z.infer<typeof turns>[number]

const requireSession = ({ api, signal }: ToolContext, sessionId: string, columns = 'id,status') =>
  api.selectOne('interview_sessions', { select: columns, id: `eq.${sessionId}` }, 'The interview session', signal)

const savedTurns = ({ api, signal }: ToolContext, sessionId: string) =>
  api.select('conversation_turns', { select: 'turn_number,speaker,content,timestamp,metadata', session_id: `eq.${sessionId}`, order: 'turn_number.asc' }, signal)

const compactQuestions = (rows: unknown) => (rows as Row[]).map((row) => ({
  id: row.id, order: row.question_order, question: row.question_text, category: row.question_category, difficulty: row.difficulty,
}))

async function generated(context: ToolContext, path: string, json: unknown) {
  const result = await context.api.app<{ session: Row; questions: Row[]; template?: unknown }>(path, {
    method: 'POST', json, signal: context.signal, timeoutMs: AI_TIMEOUT_MS,
  })
  return {
    sessionId: result.session.id,
    questions: compactQuestions(result.questions).sort((a, b) => Number(a.order) - Number(b.order)),
    ...(result.template ? { company: result.template } : {}),
  }
}

/** Numbers new turns after the saved ones, because the database does not reject duplicates. */
async function numbered(context: ToolContext, sessionId: string, added: Turn[]) {
  const existing = await savedTurns(context, sessionId)
  const last = Number(existing.at(-1)?.turn_number ?? 0)
  const now = new Date().toISOString()
  return {
    existing,
    fresh: added.map((turn, index) => ({
      turn_number: last + index + 1, speaker: turn.speaker, content: turn.content, timestamp: now,
      ...(turn.questionId ? { metadata: { type: 'question', questionId: turn.questionId } } : {}),
    })),
  }
}

/**
 * Totals from the saved answers. The stored ones are wrong after live voice, which saves
 * answers without updating them; the web app also derives them.
 */
function statistics(answers: Row[]): { answered_questions: number; average_score: number } | null {
  if (answers.length === 0) return null
  const average = answers.reduce((sum, answer) => sum + Number(answer.score), 0) / answers.length
  return { answered_questions: answers.length, average_score: Math.round(average * 100) / 100 }
}

async function updateStatistics({ api }: ToolContext, sessionId: string, extra: Row = {}): Promise<Row | null> {
  const totals = statistics(await api.select('interview_answers', { select: 'score', session_id: `eq.${sessionId}` }))
  if (!totals && Object.keys(extra).length === 0) return null
  return api.update('interview_sessions', { id: `eq.${sessionId}`, select: SESSION_COLUMNS }, {
    ...totals,
    ...extra,
  }, 'The interview session')
}

export const interviewTools = [
  defineTool({
    name: 'interview_templates_list',
    toolset: 'interviews',
    title: 'List company interview templates',
    description: 'Lists the companies that interview_company_prep supports.',
    effect: 'read',
    input: {},
    run: async (_args, { api, signal }) => ({
      templates: await api.select('company_interview_templates', { select: 'company_slug,company_name,job_role,interview_round,description', order: 'company_name.asc' }, signal),
    }),
  }),
  defineTool({
    name: 'interview_sessions_list',
    toolset: 'interviews',
    title: 'List interview sessions',
    description: 'Lists mock interview sessions, newest first, optionally for one application.',
    effect: 'read',
    input: { applicationId: id('Application').optional(), limit: z.number().int().min(1).max(100).default(25) },
    run: async (args, { api, signal }) => ({
      sessions: await api.select('interview_sessions', {
        select: SESSION_COLUMNS, order: 'started_at.desc', limit: String(args.limit),
        ...(args.applicationId ? { application_id: `eq.${args.applicationId}` } : {}),
      }, signal),
    }),
  }),
  defineTool({
    name: 'interview_session_get',
    toolset: 'interviews',
    title: 'Get an interview session',
    description: 'Returns a session with its questions, guidance, answers, scores and conversation. The guidance contains the ideal answers, so do not show it to the user before they answer.',
    effect: 'read',
    input: { sessionId: id('Interview session') },
    run: async ({ sessionId }, context) => {
      const { api, signal } = context
      const filter = `eq.${sessionId}`
      const [session, questions, answers, conversation] = await Promise.all([
        requireSession(context, sessionId, SESSION_COLUMNS),
        api.select('interview_questions', { select: QUESTION_COLUMNS, session_id: filter, order: 'question_order.asc' }, signal),
        api.select('interview_answers', {
          select: 'id,question_id,answer_text,answer_type,score,clarity_score,structure_score,relevance_score,depth_score,confidence_score,feedback,answered_at',
          session_id: filter, order: 'answered_at.asc',
        }, signal),
        savedTurns(context, sessionId),
      ])
      return { session: { ...session, ...statistics(answers) }, questions, answers, conversation }
    },
  }),
  defineTool({
    name: 'interview_generate_questions',
    toolset: 'interviews',
    title: 'Generate an interview',
    description: 'Creates a mock interview session with AI questions based on the application\'s job description.',
    effect: 'write',
    usesAI: true,
    input: {
      applicationId: id('Application'), sessionType: z.enum(['behavioral', 'technical', 'mixed']).default('mixed'),
      difficulty: difficulty.default('medium'), questionCount, companyName: z.string().trim().max(200).optional(),
    },
    run: (args, context) => generated(context, '/api/interview/generate-questions', args),
  }),
  defineTool({
    name: 'interview_company_prep',
    toolset: 'interviews',
    title: 'Generate a company interview',
    description: 'Creates a session from a company template. Get companySlug from interview_templates_list. You may receive fewer questions than requested if the template is short.',
    effect: 'write',
    usesAI: true,
    input: {
      applicationId: id('Application'), companySlug: z.string().regex(/^[a-z0-9-]{1,100}$/), questionCount,
      customizeForJob: z.boolean().default(true).describe('Adapt the questions to the job description.'),
    },
    run: (args, context) => generated(context, '/api/interview/company-prep', args),
  }),
  defineTool({
    name: 'interview_grill_resume',
    toolset: 'interviews',
    title: 'Generate a resume interview',
    description: 'Creates a session with probing questions about the claims in a resume document.',
    effect: 'write',
    usesAI: true,
    input: { applicationId: id('Application'), documentId: id('Resume document'), difficulty: difficulty.default('medium'), questionCount },
    run: (args, context) => generated(context, '/api/interview/grill-resume', args),
  }),
  defineTool({
    name: 'interview_create_session',
    toolset: 'interviews',
    title: 'Create an interview with your own questions',
    description: 'Creates a session from questions you wrote, without using ApplyOS AI. Then ask them in chat and save each result with interview_save_evaluation.',
    effect: 'write',
    input: {
      applicationId: id('Application'),
      sessionType: z.enum(['behavioral', 'technical', 'company_specific', 'mixed', 'resume_grill']).default('mixed'),
      difficulty: difficulty.default('medium'),
      companyName: z.string().trim().max(200).optional(),
      questions: z.array(z.strictObject({
        question: z.string().trim().min(1).max(2000), category: category.default('other'), difficulty: difficulty.optional(),
        idealAnswer: z.strictObject({
          structure: z.string().max(1000), keyPoints: points, exampleMetrics: points.optional(), commonPitfalls: points.optional(),
        }).optional(),
        evaluation: z.strictObject({ mustInclude: points.optional(), bonusPoints: points.optional(), redFlags: points.optional() }).optional(),
        estimatedSeconds: z.number().int().min(30).max(3600).default(180),
      })).min(1).max(20),
    },
    run: async (args, context) => {
      const { api } = context
      const application = await requireApplication(context, args.applicationId, 'id,company')
      const { id: userId } = await api.user()
      const [session] = await api.insert('interview_sessions', {
        user_id: userId, application_id: args.applicationId, session_type: args.sessionType, difficulty: args.difficulty,
        company_name: args.companyName ?? application.company ?? null, total_questions: args.questions.length,
      })
      const sessionId = String(session?.id)
      try {
        const questions = await api.insert('interview_questions', args.questions.map((question, index) => ({
          user_id: userId, session_id: sessionId, question_order: index + 1, question_text: question.question,
          question_category: question.category, difficulty: question.difficulty ?? args.difficulty,
          ideal_answer_outline: question.idealAnswer ?? null, evaluation_criteria: question.evaluation ?? null,
          estimated_duration_seconds: question.estimatedSeconds,
        })))
        return { sessionId, questions: compactQuestions(questions) }
      } catch (error) {
        // Without questions the session is useless. It was created a moment ago, so nothing else can depend on it.
        await api.remove('interview_sessions', { id: `eq.${sessionId}` }).catch(() => {})
        throw error
      }
    },
  }),
  defineTool({
    name: 'interview_submit_answer',
    toolset: 'interviews',
    title: 'Submit an answer for AI scoring',
    description: 'Scores the user\'s answer to one question with ApplyOS AI and saves the answer, scores and feedback. Submit the user\'s own words.',
    effect: 'write',
    usesAI: true,
    input: {
      sessionId: id('Interview session'), questionId: id('Interview question'), answerText,
      timeTakenSeconds: z.number().int().min(1).max(86_400).optional(),
    },
    run: async (args, context) => {
      await refuseSecondAnswer(context, args.questionId)
      const result = await context.api.app('/api/interview/submit-answer', {
        method: 'POST', json: { ...args, answerType: 'text' }, signal: context.signal, timeoutMs: AI_TIMEOUT_MS,
      })
      return { answerId: (result.answer as Row | undefined)?.id, evaluation: result.evaluation }
    },
  }),
  defineTool({
    name: 'interview_save_evaluation',
    toolset: 'interviews',
    title: 'Save your own evaluation of an answer',
    description: 'Saves the user\'s answer together with scores and feedback that you wrote, without using ApplyOS AI. Scores run from 0 to 10; be honest and refer to what the user actually said.',
    effect: 'write',
    input: {
      sessionId: id('Interview session'), questionId: id('Interview question'), answerText,
      scores: z.strictObject({ clarity: score, structure: score, relevance: score, depth: score, confidence: score }),
      feedback: z.strictObject({
        overall: z.string().trim().min(1).max(2000), strengths: points, weaknesses: points, suggestions: points,
        toneAnalysis: z.string().trim().max(1000).optional(),
      }),
      timeTakenSeconds: z.number().int().min(1).max(86_400).optional(),
    },
    run: async (args, context) => {
      const { api } = context
      await api.selectOne('interview_questions', { select: 'id', id: `eq.${args.questionId}`, session_id: `eq.${args.sessionId}` }, 'That question in this session')
      await refuseSecondAnswer(context, args.questionId)
      const { clarity, structure, relevance, depth, confidence } = args.scores
      const overall = Math.round(((clarity + structure + relevance + depth + confidence) / 5) * 100) / 100
      const { toneAnalysis, ...feedback } = args.feedback
      const [answer] = await api.insert('interview_answers', {
        user_id: (await api.user()).id, session_id: args.sessionId, question_id: args.questionId, answer_text: args.answerText,
        answer_type: 'text', score: overall, clarity_score: clarity, structure_score: structure, relevance_score: relevance,
        depth_score: depth, confidence_score: confidence, time_taken_seconds: args.timeTakenSeconds ?? null,
        feedback: { ...feedback, ...(toneAnalysis ? { tone_analysis: toneAnalysis } : {}) },
      })
      await updateStatistics(context, args.sessionId)
      return { answerId: answer?.id, score: overall }
    },
  }),
  defineTool({
    name: 'interview_converse',
    toolset: 'interviews',
    title: 'Hold a conversational interview',
    description: 'Runs a multi-step interview led by ApplyOS AI. Call "start", show the reply to the user, then call "respond" with each of their replies until completed is true. The first response is to the introduction, not to a question. "end" stops early and marks the session abandoned. Then use interview_report for scores.',
    effect: 'write',
    usesAI: true,
    input: {
      sessionId: id('Interview session'), action: z.enum(['start', 'respond', 'end']),
      userResponse: answerText.optional().describe('Required for "respond": the user\'s own words.'),
    },
    run: async (args, context) => {
      if ((args.action === 'respond') !== (args.userResponse !== undefined)) {
        throw new ApplyOSError('INVALID_INPUT', 'Pass userResponse with "respond", and only then.')
      }
      const session = await requireSession(context, args.sessionId)
      if (session.status === 'completed' || session.status === 'abandoned') throw new ApplyOSError('CONFLICT', `This session is already ${session.status}.`)
      const { state, ...reply } = await context.api.app('/api/interview/conversation', {
        method: 'POST', json: args, signal: context.signal, timeoutMs: AI_TIMEOUT_MS,
      })
      const progress = state as { currentQuestionIndex?: number; questions?: unknown[] } | undefined
      return {
        ...reply,
        completed: reply.completed === true || args.action === 'end',
        questionNumber: reply.questionNumber ?? (progress?.currentQuestionIndex ?? 0) + 1,
        totalQuestions: progress?.questions?.length,
      }
    },
  }),
  defineTool({
    name: 'interview_live_link',
    toolset: 'interviews',
    title: 'Get the link for a live voice interview',
    description: 'Returns the ApplyOS page where the user can hold a session as a realtime, spoken interview (live voice). Works for a session with questions that is in progress and has no answers or conversation yet. Give the user the link and the steps; the user must open it and start the interview, because voice needs their browser and microphone. This tool does not open the link or start anything, and the link contains no credentials.',
    effect: 'read',
    input: { sessionId: id('Interview session') },
    run: async ({ sessionId }, context) => {
      const { api, config, signal } = context
      const owner = `eq.${(await api.user()).id}`
      const session = await api.selectOne('interview_sessions', {
        select: 'id,application_id,status,conversation_mode', id: `eq.${sessionId}`, user_id: owner,
      }, 'The interview session', signal)
      const applicationId = String(session.application_id)
      const ofSession = { select: 'id', session_id: `eq.${sessionId}` }
      const [questions, answers, conversation] = await Promise.all([
        api.select('interview_questions', ofSession, signal),
        api.select('interview_answers', { ...ofSession, limit: '1' }, signal),
        api.select('conversation_turns', { ...ofSession, limit: '1' }, signal),
        api.selectOne('applications', { select: 'id', id: `eq.${applicationId}`, user_id: owner }, 'The application of this session', signal),
      ])
      // The page offers voice only for sessions in progress, and voice always starts at the first question.
      if (session.status !== 'in_progress') {
        throw new ApplyOSError('CONFLICT', `This session is ${session.status ?? 'not in progress'}, so it cannot be held as live voice. Create a new session.`)
      }
      if (questions.length === 0) throw new ApplyOSError('CONFLICT', 'This session has no questions, so live voice cannot start. Create a new session.')
      if (answers.length > 0) {
        throw new ApplyOSError('CONFLICT', 'This session already has answers, and live voice would start again and save them twice. Create a new session, or confirm with the user and use interview_reset, which deletes the answers.')
      }
      if (conversation.length > 0) throw new ApplyOSError('CONFLICT', 'This session already has a conversation, which live voice cannot continue. Create a new session.')

      const url = new URL(`/applications/${encodeURIComponent(applicationId)}`, config.appUrl)
      url.search = new URLSearchParams({ tab: 'interview', session: sessionId }).toString()
      // A session that was opened in voice mode before skips the choice between voice and text.
      const opensOn = session.conversation_mode ? 'voice_screen' : 'mode_choice'
      return {
        url: url.href,
        sessionId,
        applicationId,
        questions: questions.length,
        opensOn,
        userSteps: [
          'Sign in to ApplyOS in the browser with this same account first, then open the link.',
          ...(opensOn === 'mode_choice' ? ['Choose "Conversational Mode" (Start voice interview). "Text Mode" is not live voice.'] : []),
          'Click "Start Interview" and allow the microphone. This uses the audio source chosen in ApplyOS Settings.',
          'Keep the tab open until the report appears. Click "End Interview" to stop early.',
        ],
        afterwards: 'Wait until the user says the interview is over; do not change the session meanwhile. Then read the result with interview_session_get, or with interview_report where write tools are available. Status "completed" means that it finished. If the tab was closed early, the status stays "in_progress" and only the answers saved until then exist; interview_complete finishes it.',
      }
    },
  }),
  defineTool({
    name: 'interview_save_turns',
    toolset: 'interviews',
    title: 'Save conversation turns',
    description: 'Appends turns of an interview that you are holding in chat, so that the transcript is kept in ApplyOS. Send only turns that are not saved yet; calling it twice saves them twice.',
    effect: 'write',
    input: { sessionId: id('Interview session'), turns },
    run: async (args, context) => {
      await requireSession(context, args.sessionId)
      const { fresh } = await numbered(context, args.sessionId, args.turns)
      const result = await context.api.app<{ saved: number; errors?: string[] }>('/api/interview/live-session/flush', {
        method: 'POST', json: { sessionId: args.sessionId, turns: fresh },
      })
      return { saved: result.saved, notSaved: fresh.length - result.saved, errors: result.errors ?? [] }
    },
  }),
  defineTool({
    name: 'interview_complete',
    toolset: 'interviews',
    title: 'Finish an interview',
    description: 'Marks a session as completed, stores the full transcript and updates its statistics. Use it to finish an interview that you held yourself; interview_converse finishes by itself.',
    effect: 'write',
    input: { sessionId: id('Interview session'), unsavedTurns: turns.optional().describe('Turns not yet saved with interview_save_turns.') },
    run: async (args, context) => {
      const session = await requireSession(context, args.sessionId)
      if (session.status === 'completed' || session.status === 'abandoned') throw new ApplyOSError('CONFLICT', `This session is already ${session.status}.`)
      const { existing, fresh } = await numbered(context, args.sessionId, args.unsavedTurns ?? [])
      let turnsSaved = 0
      if (existing.length + fresh.length > 0) {
        const result = await context.api.app('/api/interview/live-session/complete', {
          method: 'POST', json: { sessionId: args.sessionId, transcript: [...existing, ...fresh], remainingTurns: fresh },
        })
        turnsSaved = Number(result.turnsSaved)
      }
      const updated = await updateStatistics(context, args.sessionId, { status: 'completed', completed_at: new Date().toISOString() })
      return { session: updated, turnsSaved, turnsNotSaved: fresh.length - turnsSaved }
    },
  }),
  defineTool({
    name: 'interview_report',
    toolset: 'interviews',
    title: 'Get an interview report',
    description: 'Scores a finished conversation with AI and saves the result. If any answers are already scored, those are returned and no AI runs.',
    effect: 'write',
    usesAI: true,
    input: { sessionId: id('Interview session') },
    run: async (args, { api, signal }) => {
      const { reportData } = await api.app<{ reportData: { session: Row; questions: Row[]; answers: Row[] } }>('/api/interview/report/generate', {
        method: 'POST', json: args, signal, timeoutMs: AI_TIMEOUT_MS,
      })
      const byId = new Map(reportData.questions.map((question) => [question.id, question.question_text]))
      return {
        averageScore: statistics(reportData.answers)?.average_score ?? reportData.session.average_score,
        answered: reportData.answers.length,
        totalQuestions: reportData.questions.length,
        answers: reportData.answers.map((answer) => ({
          question: byId.get(answer.question_id), answer: answer.answer_text, score: answer.score, clarity: answer.clarity_score,
          structure: answer.structure_score, relevance: answer.relevance_score, depth: answer.depth_score,
          confidence: answer.confidence_score, feedback: answer.feedback,
        })),
      }
    },
  }),
  defineTool({
    name: 'interview_reset',
    toolset: 'interviews',
    title: 'Reset an interview',
    description: 'Permanently deletes all answers and scores of a session so that it can be retaken. Conversation turns are kept, so a conversational interview continues where it stopped; create a new session for a fresh conversation. Confirm with the user first.',
    effect: 'write',
    destructive: true,
    input: { sessionId: id('Interview session') },
    run: async (args, { api }) => {
      await api.app('/api/interview/reset', { method: 'POST', json: args })
      return { reset: args.sessionId }
    },
  }),
  defineTool({
    name: 'audio_transcribe',
    toolset: 'interviews',
    title: 'Transcribe audio',
    description: 'Transcribes a recorded answer with the user\'s ApplyOS audio source. Up to 11 MB; the hosted app may refuse more than about 3 MB. Submit the text with interview_submit_answer or interview_converse.',
    effect: 'draft',
    usesAI: true,
    input: {
      fileName: z.string().min(1).max(200).describe('Plain file name ending in webm, ogg, m4a, mp4, mp3, wav or flac.'),
      contentBase64: z.string().max(16_000_000).optional(),
      localFile: z.boolean().optional().describe('Read fileName from the folder the user set in APPLYOS_FILES_DIR.'),
    },
    run: async (args, { api, files, signal }) => {
      const audio = await files.load(args, AUDIO_TYPES, MAX_AUDIO_BYTES)
      const result = await api.app('/api/interview/voice/transcribe', {
        method: 'POST', json: { audioChunks: [audio.bytes.toString('base64')], mimeType: audio.mimeType }, signal, timeoutMs: AI_TIMEOUT_MS,
      })
      return { transcription: result.transcription, confidence: result.confidence }
    },
  }),
]

/** Scores are averaged over all answers, so a repeated call would distort the session. */
async function refuseSecondAnswer({ api }: ToolContext, questionId: string): Promise<void> {
  const [existing] = await api.select('interview_answers', { select: 'id', question_id: `eq.${questionId}`, limit: '1' })
  if (existing) throw new ApplyOSError('CONFLICT', 'This question already has a saved answer. Use interview_reset to retake the session.')
}

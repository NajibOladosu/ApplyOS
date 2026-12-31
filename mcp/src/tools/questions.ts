import { z } from 'zod'
import { AI_TIMEOUT_MS, readEvents, type Row } from '../api.ts'
import { ApplyOSError, redact } from '../errors.ts'
import { defineTool, id } from '../tool.ts'
import { definedOnly, requireApplication } from './shared.ts'

const COLUMNS = 'id,application_id,question_text,ai_answer,manual_answer,updated_at'
const questionText = z.string().trim().min(1).max(10_000)
const answer = z.string().max(10_000)

export const questionTools = [
  defineTool({
    name: 'questions_list',
    toolset: 'questions',
    title: 'List application questions',
    description: 'Lists the saved questions of an application with their AI and manual answers.',
    effect: 'read',
    input: { applicationId: id('Application') },
    run: async ({ applicationId }, context) => {
      await requireApplication(context, applicationId)
      return { questions: await context.api.select('questions', { select: COLUMNS, application_id: `eq.${applicationId}`, order: 'created_at.asc' }, context.signal) }
    },
  }),
  defineTool({
    name: 'questions_extract_from_url',
    toolset: 'questions',
    title: 'Extract questions from a page',
    description: 'Finds open-ended application questions on a public page. ApplyOS fetches the URL. Save the ones the user wants with questions_add.',
    effect: 'draft',
    usesAI: true,
    input: { url: z.url({ protocol: /^https?$/ }).max(2048) },
    run: async (args, { api, signal }) => {
      const result = await api.app<{ questions?: string[]; error?: string }>('/api/questions/extract-from-url', {
        method: 'POST', json: args, signal, timeoutMs: AI_TIMEOUT_MS,
      })
      // The route reports an unreadable page as a success with an explanation.
      return { questions: result.questions ?? [], ...(result.error ? { note: result.error } : {}) }
    },
  }),
  defineTool({
    name: 'questions_add',
    toolset: 'questions',
    title: 'Add questions',
    description: 'Adds questions to an application, optionally with answers you or the user wrote. Questions whose text already exists are skipped.',
    effect: 'write',
    input: {
      applicationId: id('Application'),
      questions: z.array(z.strictObject({ question: questionText, manualAnswer: answer.optional() })).min(1).max(30),
    },
    run: async ({ applicationId, questions }, context) => {
      await requireApplication(context, applicationId)
      const normal = (text: unknown) => String(text).trim().toLowerCase()
      const existing = await context.api.select('questions', { select: 'question_text', application_id: `eq.${applicationId}` })
      const seen = new Set(existing.map((row) => normal(row.question_text)))
      const fresh = questions.filter(({ question }) => !seen.has(normal(question)) && seen.add(normal(question)))
      const added = fresh.length === 0 ? [] : await context.api.insert('questions', fresh.map((item) => ({
        application_id: applicationId, question_text: item.question, manual_answer: item.manualAnswer ?? null,
      })))
      return {
        added: added.map((row) => ({ id: row.id, question: row.question_text })),
        skippedDuplicates: questions.length - fresh.length,
      }
    },
  }),
  defineTool({
    name: 'questions_update',
    toolset: 'questions',
    title: 'Update a question or answer',
    description: 'Changes a question\'s text or its answers. Save text that you or the user wrote as manualAnswer. Null clears an answer.',
    effect: 'write',
    destructive: true,
    input: {
      questionId: id('Question'), question: questionText.optional(),
      manualAnswer: answer.nullable().optional(), aiAnswer: answer.nullable().optional(),
    },
    run: async (args, { api }) => ({
      question: await api.update('questions', { id: `eq.${args.questionId}`, select: COLUMNS }, definedOnly({
        question_text: args.question, manual_answer: args.manualAnswer, ai_answer: args.aiAnswer,
      }), 'The question'),
    }),
  }),
  defineTool({
    name: 'questions_delete',
    toolset: 'questions',
    title: 'Delete a question',
    description: 'Permanently deletes one question and its answers. Confirm with the user first.',
    effect: 'write',
    destructive: true,
    input: { questionId: id('Question') },
    run: async ({ questionId }, { api }) => {
      const removed = await api.remove('questions', { id: `eq.${questionId}`, select: 'id' })
      if (removed.length === 0) throw new ApplyOSError('NOT_FOUND', 'The question was not found in this account.')
      return { deleted: questionId }
    },
  }),
  defineTool({
    name: 'questions_generate_answers',
    toolset: 'questions',
    title: 'Generate saved answers',
    description: 'Writes AI answers for one saved question, or for every question of the application, and replaces their previous AI answers. Manual answers are not touched.',
    effect: 'write',
    destructive: true,
    usesAI: true,
    input: {
      applicationId: id('Application'),
      questionId: id('Question').optional().describe('Omit to answer every question.'),
      extraContext: z.string().max(5000).optional().describe('Facts or guidance to use in the answers.'),
    },
    run: async (args, { api, signal, progress }) => {
      if (args.questionId) {
        const result = await api.app<{ questions: Row[] }>('/api/questions/regenerate', { method: 'POST', json: args, signal, timeoutMs: AI_TIMEOUT_MS })
        return { answers: result.questions.map(compact), errors: [] }
      }
      const response = await api.appResponse('/api/questions/regenerate/stream', {
        method: 'POST', json: { applicationId: args.applicationId, extraContext: args.extraContext }, signal, timeoutMs: AI_TIMEOUT_MS,
      })
      const answers: unknown[] = []
      const errors: Array<{ questionId: unknown; message: string }> = []
      let total = 0
      let finished = false
      try {
        for await (const { event, data } of readEvents(response)) {
          const value = data as Row
          if (event === 'start') total = Number(value.total)
          if (event === 'answer') answers.push(compact(value))
          if (event === 'error') errors.push({ questionId: value.questionId, message: redact(String(value.message)).slice(0, 300) })
          if (event === 'done') finished = true
          if (event !== 'done') progress(`Answered ${answers.length} of ${total}`, answers.length + errors.length, total)
        }
      } catch {
        // Answers are saved one by one, so report what arrived before the connection dropped.
      }
      return {
        answers, errors, total, complete: finished && answers.length === total,
        ...(finished ? {} : { note: 'The connection ended early. Check questions_list before retrying: more answers may have been saved.' }),
      }
    },
  }),
  defineTool({
    name: 'question_answer_draft',
    toolset: 'questions',
    title: 'Draft an answer',
    description: 'Drafts an answer to any question from the user\'s resume, profile and optional job context, without saving it. This is what the browser extension uses on application forms.',
    effect: 'draft',
    usesAI: true,
    input: {
      question: questionText,
      applicationId: id('Application').optional(),
      jobDescription: z.string().max(50_000).optional(),
      previousAnswers: z.array(z.strictObject({ question: questionText, answer })).max(10).optional()
        .describe('Answers already given on this form, so that this one does not repeat them.'),
    },
    run: (args, { api, signal }) => api.app('/api/extension/answer', { method: 'POST', json: args, signal, timeoutMs: AI_TIMEOUT_MS }),
  }),
]

const compact = (row: Row) => ({ questionId: row.id, question: row.question_text, answer: row.ai_answer })

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { call, createWorld, type World } from './helpers.js'

let world: World
let client: Client
const app = randomUUID()
const doc = randomUUID()
const foreignDoc = randomUUID()
const original = randomUUID()

beforeEach(async () => {
  world = await createWorld()
  client = await world.connect()
  const user_id = world.app.userId
  Object.assign(world.app.tables, {
    applications: [{ id: app, user_id, title: 'Engineer', company: 'Acme', job_description: 'Build reliable engines in London.', url: 'https://acme.example/job', archived: false }],
    documents: [
      { id: doc, user_id, file_name: 'resume.pdf', extracted_text: 'Ada Lovelace. Wrote the first program.', file_url: 'https://storage.example/private', parsed_data: { application_details: { identity: { firstName: 'Ada' } } } },
      { id: foreignDoc, user_id: 'someone-else', file_name: 'theirs.pdf' },
    ],
    resume_versions: [{ id: original, user_id, document_id: doc, is_original: true, content_json: null, source_format: 'pdf', template_id: 'modern' }],
    application_documents: [], questions: [], document_analyses: [], interview_sessions: [], interview_questions: [], interview_answers: [], conversation_turns: [],
  })
})
afterEach(() => world.close())

const tables = () => world.app.tables
const ok = async (name: string, args: Record<string, unknown> = {}) => {
  const result = await call(client, name, args)
  expect(result.isError, result.text).toBe(false)
  return result.data
}
const failure = async (name: string, args: Record<string, unknown>) => {
  const result = await call(client, name, args)
  expect(result.isError, result.text).toBe(true)
  return result.data
}

describe('applications', () => {
  it('returns the full context for agent-native work', async () => {
    tables().application_documents!.push({ application_id: app, document_id: doc })
    tables().questions!.push({ id: 'q', application_id: app, question_text: 'Why us?' })
    const context = await ok('application_context', { applicationId: app })
    expect(context.application.job_description).toContain('engines')
    expect(context.questions).toHaveLength(1)
    expect(context.documents[0]).toMatchObject({ id: doc, file_name: 'resume.pdf' })
    expect(JSON.stringify(context)).not.toContain('storage.example')
  })

  it('creates and links, but not twice for the same URL', async () => {
    const { applicationId, warnings } = await ok('applications_create', { title: 'Analyst', url: 'https://b.example/1', documentIds: [doc] })
    expect(warnings).toEqual([])
    expect(tables().application_documents).toMatchObject([{ application_id: applicationId, document_id: doc }])
    expect((await failure('applications_create', { title: 'Analyst', url: 'https://b.example/1' })).message).toContain(applicationId)
  })

  it('does not link a document of another user', async () => {
    expect((await failure('applications_link_documents', { applicationId: app, add: [foreignDoc] })).error).toBe('NOT_FOUND')
    expect((await failure('applications_create', { title: 'X', documentIds: [foreignDoc] })).error).toBe('NOT_FOUND')
    expect(tables().application_documents).toEqual([])
    expect(tables().applications).toHaveLength(1)
  })

  it('changes only the given fields', async () => {
    await ok('applications_update', { applicationId: app, manualCoverLetter: 'Dear Acme', company: null })
    expect(tables().applications![0]).toMatchObject({ title: 'Engineer', company: null, manual_cover_letter: 'Dear Acme' })
    expect((await failure('applications_update', { applicationId: app })).error).toBe('INVALID_INPUT')
  })

  it('saves an agent-made Job Fit result against the original version, once', async () => {
    const fit = { applicationId: app, documentId: doc, score: 80, matchingKeywords: ['engines'], missingKeywords: [], strengths: ['Pioneer'], weaknesses: [], recommendations: ['Mention London'] }
    await ok('job_fit_save', fit)
    await ok('job_fit_save', { ...fit, score: 85 })
    expect(tables().document_analyses).toHaveLength(1)
    expect(tables().document_analyses![0]).toMatchObject({ resume_version_id: original, analysis_status: 'success', analysis_result: { score: 85 } })
    expect(tables().applications![0]).toMatchObject({ last_analyzed_resume_version_id: original })
  })
})

describe('Apply Kit', () => {
  const run = (extra = {}) => ok('apply_kit_run', { text: 'We are hiring an engineer in London.', documentId: doc, ...extra })
  beforeEach(() => {
    world.app.on('POST /api/apply-kit/parse', { title: 'Engineer II', company: 'Beta', job_description: 'Build.' })
    world.app.on('POST /api/applications/analyze', { analysis: { score: 70 }, resumeVersionId: original })
    world.app.on('POST /api/cover-letter/generate', { coverLetter: 'Dear Beta' })
  })

  it('runs every step in order', async () => {
    const result = await run({ coverLetterInstructions: 'Short' })
    expect(result).toMatchObject({ jobFit: { score: 70 }, coverLetter: 'Dear Beta', linkedDocumentId: doc, errors: {} })
    expect(world.app.sent('POST /api/cover-letter/generate')[0]!.json).toEqual({ applicationId: result.applicationId, instructions: 'Short' })
  })

  it('keeps the application and later steps when one step fails', async () => {
    world.app.on('POST /api/applications/analyze', { error: 'AI is busy.' }, 503)
    const result = await run()
    expect(result).toMatchObject({ coverLetter: 'Dear Beta', errors: { jobFit: 'AI is busy.' } })
    expect(tables().applications).toHaveLength(2)
  })

  it('checks the resume before spending AI quota', async () => {
    await failure('apply_kit_run', { text: 'We are hiring an engineer in London.', documentId: foreignDoc })
    expect(world.app.sent('POST /api/apply-kit/parse')).toHaveLength(0)
  })
})

describe('documents', () => {
  it('uploads real multipart files, and again after a token refresh', async () => {
    world.app.on('POST /api/documents/upload', { success: true, documents: [{ id: doc, file_name: 'cv.txt', file_url: 'https://storage.example/x', parsed_data: {}, profile_ready: true }] })
    world.app.expireAccessToken()
    const result = await call(client, 'documents_upload', { files: [{ fileName: 'cv.txt', text: 'Ada Lovelace, London' }] })
    expect(result.data).toEqual({ documents: [{ id: doc, fileName: 'cv.txt', analyzed: true, profileReady: true }], notSaved: 0 })
    const requests = world.app.sent('POST /api/documents/upload')
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
      expect(request.body).toContain('name="files"; filename="cv.txt"')
      expect(request.body).toContain('Content-Type: text/plain')
      expect(request.body).toContain('Ada Lovelace, London')
    }
  })

  it('warns that files may be saved when AI fails after the upload', async () => {
    world.app.on('POST /api/documents/upload', { error: 'Reconnect claude.' }, 503)
    expect((await failure('documents_upload', { files: [{ fileName: 'cv.txt', text: 'x y z' }] })).message).toMatch(/documents_list/)
  })

  it('pages through long text', async () => {
    tables().documents![0]!.extracted_text = 'a'.repeat(1500) + 'b'.repeat(200)
    const first = await ok('documents_get', { documentId: doc, textLimit: 1500 })
    expect(first).toMatchObject({ textLength: 1700, nextTextOffset: 1500 })
    const second = await ok('documents_get', { documentId: doc, textOffset: 1500 })
    expect(second).toMatchObject({ text: 'b'.repeat(200), nextTextOffset: null })
  })

  it('saves an agent-made analysis without losing contact details', async () => {
    const analysis = { education: [], experience: [], projects: [], skills: { technical: ['Math'], soft: [], other: [] }, achievements: [], certifications: [], keywords: [], raw_highlights: [] }
    await ok('documents_save_analysis', { documentId: doc, analysis, summary: 'A pioneer.' })
    expect(tables().documents![0]).toMatchObject({
      analysis_status: 'success', summary: 'A pioneer.',
      parsed_data: { skills: { technical: ['Math'] }, application_details: { identity: { firstName: 'Ada' } } },
    })
  })
})

describe('resumes', () => {
  const tailored = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Built engines' }] }] }
  const pdf = Buffer.from('%PDF-1.7 fake')

  it('tailors, exports and saves a draft without copying the document through the model', async () => {
    tables().document_analyses!.push({ application_id: app, document_id: doc, analysis_status: 'success', analysis_result: { recommendations: ['Mention engines'] } })
    world.app.on('POST /api/editor/apply-recommendations', { contentJson: tailored, report: { score: 90 } })
    world.app.on('POST /api/editor/export-pdf', (_request, response) => response.writeHead(200, { 'content-type': 'application/pdf', 'x-resume-page-count': '1' }).end(pdf))

    const draft = await ok('resume_tailor', { applicationId: app, documentId: doc, blocks: [{ type: 'paragraph', content: 'Made engines' }] })
    expect(draft).toMatchObject({ report: { score: 90 }, blocks: [{ content: 'Built engines' }] })
    expect(world.app.sent('POST /api/editor/apply-recommendations')[0]!.json).toMatchObject({ recommendations: ['Mention engines'], mode: 'truthful' })
    expect(tables().resume_versions).toHaveLength(1)

    const exported = await call(client, 'resume_export', { draftId: draft.draftId, fileType: 'pdf', fileName: 'Ada' })
    expect(exported.data).toMatchObject({ fileName: 'Ada.pdf', pageCount: 1, templateId: 'ats' })
    expect(exported.content[1].resource).toMatchObject({ mimeType: 'application/pdf', blob: pdf.toString('base64') })

    await ok('resume_save_version', { documentId: doc, name: 'For Acme', draftId: draft.draftId })
    expect(tables().resume_versions![1]).toMatchObject({
      application_id: app, parent_document_id: doc, template_id: 'ats', source_format: 'pdf', is_original: false, content_json: tailored,
    })
  })

  it('writes exports only into the chosen folder and refuses anything that is not a PDF', async () => {
    const folder = path.join(world.dir, 'exports')
    await mkdir(folder)
    const writer = await world.connect({ APPLYOS_FILES_DIR: folder })
    const args = { blocks: [{ type: 'h1', content: 'Ada' }], fileType: 'pdf', fileName: 'cv', saveToFolder: true }
    world.app.on('POST /api/editor/export-pdf', (_request, response) => response.end('<html>login</html>'))
    expect((await call(writer, 'resume_export', args)).data.error).toBe('SERVER_ERROR')
    world.app.on('POST /api/editor/export-pdf', (_request, response) => response.end(pdf))
    const { data } = await call(writer, 'resume_export', args)
    expect(await readFile(data.savedTo)).toEqual(pdf)
    expect(path.basename(data.savedTo)).toBe('cv.pdf')
    expect((await failure('resume_export', args)).message).toContain('APPLYOS_FILES_DIR')
  })

  it('loads plain text for an original PDF and converts an original DOCX', async () => {
    expect(await ok('resume_load', { versionId: original })).toMatchObject({ text: expect.stringContaining('Ada'), note: expect.any(String) })
    tables().resume_versions![0]!.source_format = 'docx'
    world.app.on('POST /api/editor/import-docx', { contentJson: tailored })
    expect(await ok('resume_load', { versionId: original })).toMatchObject({ blocks: [{ type: 'paragraph', content: 'Built engines' }] })
  })
})

describe('questions', () => {
  it('adds new questions once and saves manual answers', async () => {
    const questions = [{ question: 'Why us?' }, { question: 'why us? ' }, { question: 'Why you?', manualAnswer: 'I build.' }]
    expect(await ok('questions_add', { applicationId: app, questions })).toMatchObject({ skippedDuplicates: 1 })
    expect(await ok('questions_add', { applicationId: app, questions })).toMatchObject({ added: [], skippedDuplicates: 3 })
    const { questions: saved } = await ok('questions_list', { applicationId: app })
    await ok('questions_update', { questionId: saved[0].id, manualAnswer: 'Because.' })
    expect(tables().questions![0]).toMatchObject({ manual_answer: 'Because.' })
    await ok('questions_delete', { questionId: saved[1].id })
    expect(tables().questions).toHaveLength(1)
    expect((await failure('questions_delete', { questionId: saved[1].id })).error).toBe('NOT_FOUND')
  })

  it('explains an unreadable page', async () => {
    world.app.on('POST /api/questions/extract-from-url', { questions: [], error: 'The page may be protected.' })
    expect(await ok('questions_extract_from_url', { url: 'https://acme.example' })).toEqual({ questions: [], note: 'The page may be protected.' })
  })
})

describe('profile', () => {
  const stored = {
    version: 1, contact: { email: 'ada@example.com', phone: '' }, eeo: { gender: 'private answer' }, futureField: { keep: true },
    screening: [{ id: 's1', question: 'Notice period?', answer: '1 month', category: 'x', updatedAt: 'old' }],
  }
  beforeEach(() => { tables().users![0]!.autofill_profile = structuredClone(stored) })

  it('hides demographic answers', async () => {
    const result = await call(client, 'profile_get')
    expect(result.data.profile.contact.email).toBe('ada@example.com')
    expect(result.text).not.toContain('private answer')
    expect((await call(client, 'profile_update', { changes: { eeo: { gender: 'x' } } })).isError).toBe(true)
  })

  it('merges changes and leaves everything else as it was', async () => {
    const result = await ok('profile_update', {
      changes: { contact: { phone: '123' }, screeningAnswers: [{ question: 'notice period?', answer: '2 weeks' }], skills: 'Math' },
    })
    expect(result.changed).toEqual(['contact.phone', 'skills', 'screening: notice period?'])
    expect(tables().users![0]!.autofill_profile).toMatchObject({
      contact: { email: 'ada@example.com', phone: '123' }, eeo: stored.eeo, futureField: stored.futureField,
      screening: [{ id: 's1', answer: '2 weeks', category: 'x' }],
    })
  })

  it('can fill blanks only', async () => {
    const result = await ok('profile_update', { onlyFillBlank: true, changes: { contact: { email: 'other@example.com', phone: '123' } } })
    expect(result).toEqual({ changed: ['contact.phone'], kept: ['contact.email'] })
  })

  it('reads a file as multipart without saving', async () => {
    const folder = path.join(world.dir, 'shared')
    await mkdir(folder)
    await writeFile(path.join(folder, 'cv.md'), '# Ada Lovelace')
    world.app.on('POST /api/extension/profile/import', { profile: { identity: { firstName: 'Ada' } } })
    const reader = await world.connect({ APPLYOS_FILES_DIR: folder, APPLYOS_ACCESS: 'draft' })
    expect((await call(reader, 'profile_import', { file: { fileName: 'cv.md', localFile: true } })).data.profile.identity.firstName).toBe('Ada')
    expect(world.app.sent('POST /api/extension/profile/import')[0]!.body).toContain('name="file"; filename="cv.md"')
  })
})

describe('interviews', () => {
  const create = async () => ok('interview_create_session', { applicationId: app, questions: [{ question: 'Tell me about engines.' }, { question: 'And programs?' }] })
  const evaluation = {
    answerText: 'I wrote notes.', scores: { clarity: 8, structure: 7, relevance: 9, depth: 6, confidence: 8 },
    feedback: { overall: 'Good', strengths: ['Clear'], weaknesses: [], suggestions: ['Add numbers'] },
  }

  it('runs a whole agent-led interview', async () => {
    const { sessionId, questions } = await create()
    expect(questions.map((question: { order: number }) => question.order)).toEqual([1, 2])
    const answer = { sessionId, questionId: questions[0].id, ...evaluation }
    expect((await ok('interview_save_evaluation', answer)).score).toBe(7.6)
    expect((await failure('interview_save_evaluation', answer)).error).toBe('CONFLICT')

    tables().conversation_turns!.push({ session_id: sessionId, turn_number: 4, speaker: 'ai', content: 'Hello' })
    world.app.on('POST /api/interview/live-session/complete', { turnsSaved: 1 })
    const result = await ok('interview_complete', { sessionId, unsavedTurns: [{ speaker: 'user', content: 'Bye', questionId: questions[1].id }] })
    expect(result).toMatchObject({ turnsSaved: 1, turnsNotSaved: 0, session: { status: 'completed', answered_questions: 1, average_score: 7.6 } })
    const sent = world.app.sent('POST /api/interview/live-session/complete')[0]!.json as { transcript: unknown[]; remainingTurns: unknown[] }
    expect(sent.transcript).toHaveLength(2)
    expect(sent.remainingTurns).toMatchObject([{ turn_number: 5, speaker: 'user' }])
    expect((await failure('interview_complete', { sessionId })).error).toBe('CONFLICT')
  })

  it('refuses a question from another session', async () => {
    const one = await create()
    const two = await create()
    expect((await failure('interview_save_evaluation', { sessionId: one.sessionId, questionId: two.questions[0].id, ...evaluation })).error).toBe('NOT_FOUND')
  })

  it('holds a multi-step conversation without returning the whole state', async () => {
    const { sessionId } = await create()
    const state = { currentQuestionIndex: 0, questions: [{ ideal_answer_outline: 'spoiler' }, {}], turns: [] }
    world.app.on('POST /api/interview/conversation', { type: 'introduction', content: 'Hello!', state })
    const started = await call(client, 'interview_converse', { sessionId, action: 'start' })
    expect(started.data).toMatchObject({ type: 'introduction', content: 'Hello!', completed: false, totalQuestions: 2 })
    expect(started.text).not.toContain('spoiler')
    expect((await failure('interview_converse', { sessionId, action: 'respond' })).error).toBe('INVALID_INPUT')
    world.app.on('POST /api/interview/conversation', { type: 'conclusion', content: 'Thanks', completed: true, state })
    expect((await ok('interview_converse', { sessionId, action: 'respond', userResponse: 'Hi' })).completed).toBe(true)
  })

  it('reports turns that could not be saved', async () => {
    const { sessionId } = await create()
    world.app.on('POST /api/interview/live-session/flush', { saved: 1, errors: ['Turn 2: failed to save'] }, 207)
    expect(await ok('interview_save_turns', { sessionId, turns: [{ speaker: 'ai', content: 'A' }, { speaker: 'user', content: 'B' }] }))
      .toEqual({ saved: 1, notSaved: 1, errors: ['Turn 2: failed to save'] })
  })

  describe('live voice link', () => {
    const session = (sessionId: string) => tables().interview_sessions!.find((row) => row.id === sessionId)!

    it('links to the session in the configured app without starting anything', async () => {
      const { sessionId } = await create()
      const before = structuredClone(tables())
      world.app.requests.length = 0
      const result = await call(client, 'interview_live_link', { sessionId })
      expect(result.isError, result.text).toBe(false)
      expect(result.data).toMatchObject({ sessionId, applicationId: app, questions: 2, opensOn: 'mode_choice' })

      const url = new URL(result.data.url)
      expect(url.origin).toBe(world.app.url)
      expect(url.pathname).toBe(`/applications/${app}`)
      expect([...url.searchParams]).toEqual([['tab', 'interview'], ['session', sessionId]])
      expect(result.data.userSteps.join(' ')).toContain('Conversational Mode')
      expect(result.data.afterwards).toMatch(/interview_session_get.*interview_report/)

      expect(world.app.requests.every((request) => request.method === 'GET' && request.path.startsWith('/rest/v1/'))).toBe(true)
      expect(tables()).toEqual(before)
      expect(result.text).not.toContain(world.app.accessToken)
      expect(result.text).not.toContain('Tell me about engines')
    })

    it('is offered with read access as a read-only tool', async () => {
      const { sessionId } = await create()
      const reader = await world.connect({ APPLYOS_ACCESS: 'read' })
      const tool = (await reader.listTools()).tools.find(({ name }) => name === 'interview_live_link')
      expect(tool).toMatchObject({ description: expect.stringMatching(/live voice.*Read-only/s), annotations: { readOnlyHint: true, destructiveHint: false } })
      expect((await call(reader, 'interview_live_link', { sessionId })).isError).toBe(false)
    })

    it('says when an interrupted voice interview skips the mode choice', async () => {
      const { sessionId } = await create()
      session(sessionId).conversation_mode = true
      const result = await ok('interview_live_link', { sessionId })
      expect(result.opensOn).toBe('voice_screen')
      expect(result.userSteps.join(' ')).not.toContain('Conversational Mode')
    })

    it('does not reveal or link a session of another user', async () => {
      const foreign = randomUUID()
      const foreignApp = randomUUID()
      tables().interview_sessions!.push({ id: foreign, user_id: 'someone-else', application_id: foreignApp, status: 'in_progress', conversation_mode: false })
      tables().interview_questions!.push({ id: randomUUID(), user_id: 'someone-else', session_id: foreign })
      const missing = await failure('interview_live_link', { sessionId: randomUUID() })
      expect(missing.error).toBe('NOT_FOUND')
      const result = await failure('interview_live_link', { sessionId: foreign })
      expect(result).toEqual(missing)
      expect(JSON.stringify(result)).not.toContain(foreignApp)
      expect(world.app.sent('GET /rest/v1/interview_sessions').at(-1)!.query.get('user_id')).toBe(`eq.${world.app.userId}`)
    })

    it('refuses a session whose application is not in this account', async () => {
      const { sessionId } = await create()
      session(sessionId).application_id = randomUUID()
      expect((await failure('interview_live_link', { sessionId })).error).toBe('NOT_FOUND')
    })

    it.each(['completed', 'abandoned'])('refuses a session that is %s', async (status) => {
      const { sessionId } = await create()
      session(sessionId).status = status
      expect(await failure('interview_live_link', { sessionId })).toMatchObject({ error: 'CONFLICT', message: expect.stringContaining(status) })
    })

    it('refuses a session without questions, with answers or with a chat conversation', async () => {
      const { sessionId, questions } = await create()
      tables().conversation_turns!.push({ session_id: sessionId, turn_number: 1, speaker: 'ai', content: 'Hello' })
      expect(await failure('interview_live_link', { sessionId })).toMatchObject({ error: 'CONFLICT', message: expect.stringContaining('new session') })
      tables().conversation_turns = []
      await ok('interview_save_evaluation', { sessionId, questionId: questions[0].id, ...evaluation })
      expect(await failure('interview_live_link', { sessionId })).toMatchObject({ error: 'CONFLICT', message: expect.stringContaining('interview_reset') })
      tables().interview_answers = []
      tables().interview_questions = []
      expect(await failure('interview_live_link', { sessionId })).toMatchObject({ error: 'CONFLICT', message: expect.stringContaining('no questions') })
    })
  })

  it('reports correct totals after live voice, which leaves the stored ones stale', async () => {
    const { sessionId, questions } = await create()
    const answers = [8, 7].map((score, index) => ({
      id: randomUUID(), user_id: world.app.userId, session_id: sessionId, question_id: questions[index].id, answer_text: 'Spoken', answer_type: 'voice', score,
    }))
    tables().interview_answers!.push(...answers)
    const session = Object.assign(tables().interview_sessions![0]!, { status: 'completed', conversation_mode: true, answered_questions: 0, average_score: null })
    expect((await ok('interview_session_get', { sessionId })).session).toMatchObject({ status: 'completed', answered_questions: 2, average_score: 7.5 })
    world.app.on('POST /api/interview/report/generate', { reportData: { session, answers, questions: tables().interview_questions! } })
    expect(await ok('interview_report', { sessionId })).toMatchObject({ averageScore: 7.5, answered: 2, totalQuestions: 2 })
  })

  it('sends audio as base64 JSON with its type', async () => {
    world.app.on('POST /api/interview/voice/transcribe', { transcription: 'Hello', confidence: 0.9 })
    const contentBase64 = Buffer.from('fake audio').toString('base64')
    expect(await ok('audio_transcribe', { fileName: 'answer.webm', contentBase64 })).toEqual({ transcription: 'Hello', confidence: 0.9 })
    expect(world.app.sent('POST /api/interview/voice/transcribe')[0]!.json).toEqual({ audioChunks: [contentBase64], mimeType: 'audio/webm' })
  })
})

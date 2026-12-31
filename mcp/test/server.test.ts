import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from './fake-applyos.js'
import { call, createWorld, type World } from './helpers.js'

let world: World
let client: Client
beforeEach(async () => {
  world = await createWorld()
  client = await world.connect()
})
afterEach(() => world.close())

const ID = '11111111-1111-4111-8111-111111111111'

describe('tool discovery', () => {
  it('describes every tool, its inputs and its effect', async () => {
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(59)
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length)
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z][a-z_]{2,63}$/)
      expect(tool.description).toMatch(/Read-only|Does not change|Changes saved/)
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
      expect(tool.annotations).toMatchObject({ readOnlyHint: expect.any(Boolean), destructiveHint: expect.any(Boolean) })
    }
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
    expect(byName.applications_list!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false })
    expect(byName.questions_delete!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(byName.cover_letter_generate!.description).toContain('Uses AI quota')
  })

  it('never offers a way to pass or read credentials', async () => {
    const { tools } = await client.listTools()
    const inputs = tools.flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}))
    expect(inputs.filter((name) => /api.?key|token|password|secret|cookie/i.test(name))).toEqual([])
  })

  it('offers only what the access level and toolsets allow', async () => {
    const names = async (env: Record<string, string>) => (await (await world.connect(env)).listTools()).tools.map((tool) => tool.name)
    const read = await names({ APPLYOS_ACCESS: 'read' })
    expect(read).toContain('application_context')
    expect(read).not.toContain('resume_tailor')
    const draft = await names({ APPLYOS_ACCESS: 'draft' })
    expect(draft).toContain('resume_tailor')
    expect(draft).not.toContain('applications_update')
    expect(await names({ APPLYOS_TOOLSETS: 'questions', APPLYOS_ACCESS: 'read' })).toEqual(['questions_list'])
  })

  it('refuses a write tool that the access level hides', async () => {
    const reader = await world.connect({ APPLYOS_ACCESS: 'read' })
    const result = await call(reader, 'applications_create', { title: 'X' }).catch((error: Error) => ({ isError: true, text: error.message }))
    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/not found/i)
    expect(world.app.sent('POST /rest/v1/applications')).toHaveLength(0)
  })

  it('offers guided prompts', async () => {
    expect((await client.listPrompts()).prompts.map((prompt) => prompt.name)).toEqual(['apply_to_job', 'tailor_resume', 'answer_questions', 'mock_interview'])
    for (const [name, args] of Object.entries<Record<string, string>>({ apply_to_job: { job: 'https://example.com/job' }, tailor_resume: { applicationId: ID }, answer_questions: { applicationId: ID } })) {
      const { messages } = await client.getPrompt({ name, arguments: args })
      const text = (messages[0]!.content as { text: string }).text
      expect(text).toContain('Do the reading and writing yourself')
      expect(text).not.toMatch(/job_parse|job_fit_analyze|resume_tailor|cover_letter_generate|questions_generate/)
    }
    const prompt = await client.getPrompt({ name: 'mock_interview', arguments: { applicationId: ID } })
    expect(JSON.stringify(prompt.messages)).toContain(ID)
  })
})

describe('errors', () => {
  it('rejects wrong and unknown arguments before any request', async () => {
    world.app.requests.length = 0
    for (const [name, args] of [
      ['application_context', { applicationId: 'not-an-id' }],
      ['applications_list', { limt: 5 }],
      ['job_parse', { url: 'file:///etc/passwd' }],
    ] as const) {
      expect((await call(client, name, args)).isError).toBe(true)
    }
    expect(world.app.requests).toHaveLength(0)
  })

  it('tells a signed-out user how to sign in', async () => {
    const other = await createWorld({ signedIn: false })
    try {
      const result = await call(await other.connect(), 'applications_list')
      expect(result).toMatchObject({ isError: true, data: { error: 'AUTH_REQUIRED', message: expect.stringContaining('applyos-mcp login') } })
    } finally {
      await other.close()
    }
  })

  it.each([
    [429, { error: 'Too many requests.', retryAfter: 42 }, { error: 'RATE_LIMITED', retryAfterSeconds: 42 }],
    [429, { error: 'Shared AI is at its limit.', code: 'HOSTED_AI_LIMIT', retryAfter: 720 }, { error: 'HOSTED_AI_LIMIT', retryAfterSeconds: 720, message: expect.stringMatching(/12 minutes\. Do not retry AI tools\. Do this work yourself/) }],
    [429, { error: 'Too many requests.', code: 'APP_RATE_LIMIT', retryAfter: 9 }, { error: 'RATE_LIMITED', retryAfterSeconds: 9 }],
    [503, { error: 'Your selected claude connection is missing.' }, { error: 'AI_UNAVAILABLE', message: 'Your selected claude connection is missing.' }],
    [400, { error: 'Too short.' }, { error: 'INVALID_INPUT', message: 'Too short.' }],
    [500, { error: 'Unexpected error.' }, { error: 'SERVER_ERROR' }],
  ])('maps HTTP %i to a useful error', async (status, body, expected) => {
    world.app.on('POST /api/ai/summarize-jd', body, status)
    const result = await call(client, 'job_summarize', { jobDescription: 'A job description that is long enough.' })
    expect(result.isError).toBe(true)
    expect(result.data).toMatchObject(expected)
  })

  it('removes credentials from server messages and hides HTML pages', async () => {
    const route = 'POST /api/ai/summarize-jd'
    const args = { jobDescription: 'A job description that is long enough.' }
    world.app.on(route, { error: `Key AIzaSyA1234567890abcdefghijklmno and Bearer ${world.app.accessToken} failed` }, 500)
    const redacted = await call(client, 'job_summarize', args)
    expect(redacted.text).not.toContain('AIza')
    expect(redacted.text).not.toContain(world.app.accessToken)
    world.app.on(route, (_request, response) => response.writeHead(502, { 'content-type': 'text/html' }).end('<html>internal host 10.0.0.1</html>'))
    expect((await call(client, 'job_summarize', args)).text).not.toContain('10.0.0.1')
  })

  it('does not follow redirects with the session token', async () => {
    let followed = false
    world.app.on('GET /elsewhere', () => { followed = true })
    world.app.on('GET /api/ai/connections', (_request, response) => response.writeHead(307, { location: '/elsewhere' }).end())
    expect((await call(client, 'ai_sources_get')).data.error).toBe('CONFIG')
    expect(followed).toBe(false)
  })

  it('does not reveal database details', async () => {
    const result = await call(client, 'applications_link_documents', { applicationId: ID, add: [ID] })
    expect(result.isError).toBe(true)
    expect(result.text).not.toMatch(/secret_table|row-level/)
  })
})

describe('long calls', () => {
  it('stops the request when the client cancels', async () => {
    let closed = false
    world.app.on('POST /api/ai/summarize-jd', (_request, response) => { response.on('close', () => { closed = true }) })
    const controller = new AbortController()
    const pending = call(client, 'job_summarize', { jobDescription: 'A job description that is long enough.' }, { signal: controller.signal })
    pending.catch(() => {})
    await vi.waitFor(() => expect(world.app.sent('POST /api/ai/summarize-jd')).toHaveLength(1))
    controller.abort('changed my mind')
    await expect(pending).rejects.toThrow()
    await vi.waitFor(() => expect(closed).toBe(true))
  })

  it('streams answers, reports progress and keeps partial results', async () => {
    world.app.on('POST /api/questions/regenerate/stream', async (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const events = 'event: start\ndata: {"total":3}\n\n'
        + 'event: answer\ndata: {"id":"q1","question_text":"Why us?","ai_answer":"Because ✓"}\n\n'
        + 'event: error\ndata: {"questionId":"q2","message":"failed with sk-abcdefghijklmnopqrstuv"}\n\n'
      // Split inside the three-byte check mark to prove that chunks are decoded as a stream.
      const bytes = Buffer.from(events)
      const cut = bytes.indexOf(Buffer.from('✓')) + 1
      response.write(bytes.subarray(0, cut))
      await new Promise((resolve) => setTimeout(resolve, 20))
      response.write(bytes.subarray(cut))
      response.end()
    })
    const messages: string[] = []
    const result = await call(client, 'questions_generate_answers', { applicationId: ID }, { onprogress: (update: { message?: string }) => messages.push(update.message ?? '') })
    expect(result.data).toMatchObject({
      answers: [{ questionId: 'q1', answer: 'Because ✓' }], errors: [{ questionId: 'q2' }], total: 3, complete: false,
      note: expect.stringContaining('questions_list'),
    })
    expect(result.text).not.toContain('sk-abc')
    expect(messages).toContain('Answered 1 of 3 (1/3)')
  })
})

describe('account', () => {
  it('reports the account without tokens', async () => {
    world.app.on('GET /api/ai/connections', { textSource: 'claude', audioSource: 'gemini', connections: [] })
    const result = await call(client, 'applyos_status')
    expect(result.data).toMatchObject({ account: 'ada@example.com', access: 'full', ai: { textSource: 'claude' } })
    expect(result.text).not.toMatch(/refresh|e30\./)
  })

  it('still answers when AI settings cannot be loaded', async () => {
    world.app.on('GET /api/ai/connections', (_request, response) => send(response, 503, { error: 'Not set up.' }))
    expect((await call(client, 'applyos_status')).data.ai).toEqual({ unavailable: 'Not set up.' })
  })
})

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildHandoff, type HandoffTask } from '@/lib/agent-handoff'
import { errorFromResponse, formatWait, HostedAILimitError, hostedLimitFrom } from '@/lib/ai-errors'
import { AGENT_PROMPTS, HOSTED_CLIENTS, HOSTED_MCP_URL, MCP_CLIENTS, PLUGIN_LOGIN_COMMAND } from '@/lib/mcp-clients'

const TASKS: HandoffTask[] = [
  { kind: 'job-fit', applicationId: 'APP', documentId: 'DOC', resumeVersionId: 'VER' },
  { kind: 'cover-letter', applicationId: 'APP' },
  { kind: 'apply-kit', applicationId: 'APP', documentId: 'DOC', jobFit: true, coverLetter: true },
  { kind: 'answers', applicationId: 'APP' },
  { kind: 'answers', applicationId: 'APP', questionId: 'QUE' },
  { kind: 'extract-questions', applicationId: 'APP' },
  { kind: 'extract-questions' },
  { kind: 'new-application', documentId: 'DOC' },
  { kind: 'document-analysis', documentIds: ['DOC', 'DOC2'] },
  { kind: 'document-report', documentId: 'DOC' },
  { kind: 'tailor-resume', documentId: 'DOC', resumeVersionId: 'VER', applicationId: 'APP' },
  { kind: 'tailor-resume', documentId: 'DOC' },
  { kind: 'rewrite-text', documentId: 'DOC' },
  { kind: 'profile-import' },
  { kind: 'interview-questions', applicationId: 'APP', sessionType: 'behavioral' },
  { kind: 'interview-answer', sessionId: 'SES', questionId: 'QUE' },
  { kind: 'interview-voice', sessionId: 'SES' },
  { kind: 'interview-transcription', sessionId: 'SES' },
  { kind: 'interview-report', sessionId: 'SES' },
]

const root = path.resolve(__dirname, '../../..')
const toolSource = readdirSync(path.join(root, 'mcp/src/tools'))
  .map((file) => readFileSync(path.join(root, 'mcp/src/tools', file), 'utf8'))
  .join('\n')
const tools = toolSource.split(/\bname: '/).slice(1).map((part) => ({ name: part.slice(0, part.indexOf("'")), usesAI: part.includes('usesAI: true') }))
const aiTools = tools.filter((tool) => tool.usesAI).map((tool) => tool.name)
const toolNames = (text: string) => text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []

describe('handoff prompts', () => {
  it('reads the tool list from the MCP server', () => {
    expect(tools).toHaveLength(59)
    expect(aiTools).toEqual(expect.arrayContaining(['cover_letter_generate', 'resume_tailor', 'job_fit_analyze']))
  })

  it.each(TASKS.map((task) => [task.kind, task] as const))('%s names real tools, none of which spend ApplyOS AI', (_kind, task) => {
    const { prompt, action, kept } = buildHandoff(task)
    const names = toolNames(prompt)
    expect(names.filter((name) => !tools.some((tool) => tool.name === name))).toEqual([])
    expect(names.filter((name) => aiTools.includes(name))).toEqual([])
    expect(prompt).toContain('Do not call ApplyOS tools marked "Uses AI quota"')
    for (const [key, id] of Object.entries(task)) {
      if (/Id$/.test(key) && !(task.kind === 'tailor-resume' && key === 'documentId' && task.resumeVersionId)) expect(prompt).toContain(id as string)
    }
    expect(action).not.toBe('')
    expect(kept).toMatch(/\.$/)
  })

  it('on the website keep the writing with the agent', () => {
    for (const { prompt } of AGENT_PROMPTS) {
      expect(prompt).toContain('Do not use ApplyOS tools marked "Uses AI quota"')
      expect(toolNames(prompt).filter((name) => aiTools.includes(name))).toEqual([])
    }
  })
})

describe('setup on /mcp', () => {
  const client = (id: string) => MCP_CLIENTS.find((candidate) => candidate.id === id)!

  it('pins the version of the published package', () => {
    const { version } = JSON.parse(readFileSync(path.join(root, 'mcp/package.json'), 'utf8'))
    expect(PLUGIN_LOGIN_COMMAND).toBe(`npx -y applyos-mcp@${version} login`)
  })

  it('uses only names that "applyos-mcp config" knows', () => {
    const source = readFileSync(path.join(root, 'mcp/src/clients.ts'), 'utf8')
    for (const { command, note = '' } of MCP_CLIENTS) {
      for (const [, name] of `${command} ${note}`.matchAll(/applyos-mcp config ([a-z-]+)/g)) {
        expect(source).toMatch(new RegExp(`^  '?${name}'?: \\(\\) =>`, 'm'))
      }
    }
  })

  it('builds install links that carry the same server', () => {
    const cursor = new URL(client('cursor').installLink!)
    expect(cursor.searchParams.get('name')).toBe('applyos')
    expect(JSON.parse(atob(cursor.searchParams.get('config')!))).toEqual({ command: 'applyos-mcp' })
    const vscode = client('vscode').installLink!
    expect(JSON.parse(decodeURIComponent(vscode.slice(vscode.indexOf('?') + 1)))).toEqual({ name: 'applyos', command: 'applyos-mcp' })
  })
})

describe('hosted setup on /mcp', () => {
  const read = (file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8'))
  const link = (id: string) => HOSTED_CLIENTS.find((client) => client.id === id)!.link!.href

  it('gives the same address everywhere', () => {
    expect(HOSTED_MCP_URL).toBe('https://www.applyos.io/api/mcp')
    expect(read('mcp/server.json').remotes).toEqual([{ type: 'streamable-http', url: HOSTED_MCP_URL }])
    expect(read('plugins/applyos-claude/.mcp.json').mcpServers.applyos).toEqual({ type: 'http', url: HOSTED_MCP_URL })
    for (const { command } of HOSTED_CLIENTS) if (command) expect(command).toContain(HOSTED_MCP_URL)
  })

  it('builds install links that carry the address', () => {
    expect(JSON.parse(atob(new URL(link('cursor')).searchParams.get('config')!))).toEqual({ url: HOSTED_MCP_URL })
    const vscode = link('vscode')
    expect(JSON.parse(decodeURIComponent(vscode.slice(vscode.indexOf('?') + 1)))).toEqual({ name: 'applyos', type: 'http', url: HOSTED_MCP_URL })
  })

  it('names the marketplace and plugin that exist', () => {
    const marketplace = read('.claude-plugin/marketplace.json')
    const [plugin] = marketplace.plugins
    expect(HOSTED_CLIENTS.find((client) => client.id === 'claude-code')!.plugin).toContain(`claude plugin install ${plugin.name}@${marketplace.name}`)
    expect(read(`${plugin.source}/.claude-plugin/plugin.json`).name).toBe(plugin.name)
  })
})

describe('AI errors in the browser', () => {
  it('recognises only the hosted limit', () => {
    expect(hostedLimitFrom({ code: 'HOSTED_AI_LIMIT', error: 'Limit', retryAfter: 90 })).toMatchObject({ message: 'Limit', retryAfter: 90 })
    for (const code of ['HOSTED_AI_BUSY', 'AI_CONNECTION', 'APP_RATE_LIMIT', undefined]) expect(hostedLimitFrom({ code, error: 'x' })).toBeNull()
    expect(hostedLimitFrom(null)).toBeNull()
  })

  it('keeps the server message and survives a body that is not JSON', async () => {
    const limit = await errorFromResponse(Response.json({ code: 'HOSTED_AI_LIMIT', error: 'Limit' }, { status: 429 }), 'Fallback')
    expect(limit).toBeInstanceOf(HostedAILimitError)
    expect((await errorFromResponse(Response.json({ error: 'Too many requests' }, { status: 429 }), 'Fallback')).message).toBe('Too many requests')
    expect((await errorFromResponse(new Response('<html>', { status: 502 }), 'Fallback')).message).toBe('Fallback')
  })

  it.each([[1, 'about 1 second'], [40, 'about 40 seconds'], [720, 'about 12 minutes'], [18_000, 'about 5 hours']])('formats %i seconds', (seconds, text) => {
    expect(formatWait(seconds)).toBe(text)
  })
})

import { z } from 'zod'
import { ApplyOSError } from '../errors.ts'
import { defineTool, type ToolContext } from '../tool.ts'

const provider = z.enum(['claude', 'openai', 'gemini'])

export const accountTools = [
  defineTool({
    name: 'applyos_status',
    toolset: 'account',
    title: 'Check ApplyOS connection',
    description: 'Shows which ApplyOS account is signed in, what this server is allowed to do, and which AI source ApplyOS will use. Helps to find out why another tool fails.',
    effect: 'read',
    input: {},
    run: async (_args, { api, config, files, signal }) => {
      const user = await api.user()
      const ai = await api.app('/api/ai/connections', { signal }).catch((error: unknown) => ({
        unavailable: error instanceof ApplyOSError ? error.message : 'Could not load AI settings.',
      }))
      return {
        account: user.email,
        app: user.appUrl,
        access: config.access,
        toolsets: [...config.toolsets],
        localFiles: files.enabled ? 'enabled for one folder' : 'disabled',
        ai,
      }
    },
  }),
  defineTool({
    name: 'ai_sources_get',
    toolset: 'account',
    title: 'Get AI sources',
    description: 'Lists the AI source chosen for text and for audio, and which of the user\'s own providers are connected. API keys are never returned.',
    effect: 'read',
    input: {},
    run: (_args, { api, signal }: ToolContext) => api.app('/api/ai/connections', { signal }),
  }),
  defineTool({
    name: 'ai_source_select',
    toolset: 'account',
    title: 'Choose AI source',
    description: 'Switches the AI that ApplyOS uses for text or audio everywhere, including the website and extension. A user\'s own provider bills that user directly. Only providers that are already connected in ApplyOS Settings can be chosen.',
    effect: 'write',
    destructive: true,
    input: {
      kind: z.enum(['text', 'audio']),
      source: z.enum(['applyos', 'claude', 'openai', 'gemini']).describe('"claude" works for text only.'),
    },
    run: (args, { api }) => api.app('/api/ai/connections/select', { method: 'PATCH', json: args }),
  }),
  defineTool({
    name: 'ai_connection_test',
    toolset: 'account',
    title: 'Test AI connection',
    description: 'Checks that a connected provider key still works. The key stays on the ApplyOS server.',
    effect: 'draft',
    usesAI: true,
    input: { provider },
    run: (args, { api, signal }) => api.app('/api/ai/connections/test', { method: 'POST', json: args, signal, timeoutMs: 60_000 }),
  }),
]

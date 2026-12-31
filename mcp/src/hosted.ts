import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { ApiClient, type SessionSource } from './api.ts'
import type { AccessLevel } from './config.ts'
import { FileAccess } from './files.ts'
import type { DraftStore } from './resume.ts'
import { ALLOWED, createServer } from './server.ts'
import type { Tool } from './tool.ts'
import { documentFile } from './tools/documents.ts'
import { allTools } from './tools/index.ts'

/**
 * The same tools served over Streamable HTTP by the ApplyOS web app. This file
 * is not part of the npm package, and it must not import anything that reads
 * the local disk, environment or saved session.
 */

/** Released as the `remotes` entry of server.json. The npm package has its own version. */
export const HOSTED_VERSION = '0.2.0'
/** Hosting refuses request bodies above 4.5 MB. */
export const MAX_HOSTED_BODY_BYTES = 4 * 1024 * 1024
/** Leaves room for the rest of the request. Base64 adds a third, so this is a file of about 2.8 MB. */
const MAX_BASE64 = 3_800_000

const TOOLSETS = new Set(allTools.map((tool) => tool.toolset))
const RECONNECT = 'ask the user to reconnect ApplyOS in the connector or MCP settings of this app, which opens the ApplyOS sign-in page.'

const base64 = z.string().max(MAX_BASE64)
const hostedFile = documentFile.omit({ localFile: true })
  .extend({ contentBase64: base64.optional().describe('Content of any supported file, up to about 2.8 MB.') })
  .describe('Exactly one of text or contentBase64 is required.')

/**
 * The Claude directory accepts only servers that retrieve resources their developer controls
 * (Software Directory Policy, 3.F). These tools make ApplyOS fetch any page the user names, so
 * only the npm package has them. Here the AI app reads the page and passes on the text.
 */
const NOT_HOSTED = new Set(['job_parse', 'questions_extract_from_url'])

/** Removes arguments that name a folder on the user's computer or a page for ApplyOS to fetch. */
const ADAPTED: Record<string, (tool: Tool) => Partial<Tool>> = {
  apply_kit_run: (tool) => ({
    description: 'Creates an application from the pasted text of a job posting, links a resume, then runs Job Fit and writes a cover letter. ApplyOS does not open web pages here; applications_update can add the address of the posting. If a later step fails, the application is kept and the failure is listed in "errors". job_fit_analyze and cover_letter_generate run those steps again for the existing application, while a repeated apply_kit_run starts over.',
    // Without an address there is no duplicate to look for.
    input: tool.input.omit({ url: true, allowDuplicate: true }).required({ text: true }),
  }),
  documents_upload: () => ({
    description: 'Uploads 1 to 5 files, about 2.8 MB in total, to the user\'s ApplyOS documents and analyzes them with AI. Larger files can be uploaded on the ApplyOS website.',
    input: z.strictObject({ files: z.array(hostedFile).min(1).max(5) }),
  }),
  profile_import: (tool) => ({ input: tool.input.extend({ file: hostedFile.optional() }) }),
  audio_transcribe: (tool) => ({
    description: 'Transcribes a recorded answer of up to about 2.8 MB with the user\'s ApplyOS audio source. interview_submit_answer and interview_converse accept the text.',
    input: tool.input.omit({ localFile: true }).extend({ contentBase64: base64 }),
  }),
  resume_export: (tool) => ({
    description: 'Creates a PDF or DOCX and returns it as an embedded file, which some clients cannot display. The ApplyOS website can export the same version.',
    input: tool.input.omit({ saveToFolder: true }),
  }),
}

export const hostedTools: Tool[] = allTools
  .filter((tool) => !NOT_HOSTED.has(tool.name))
  .map((tool) => ({ ...tool, ...ADAPTED[tool.name]?.(tool) }))

/** The lowest access level that can run every tool this request calls, or null if it calls none. */
export function accessNeeded(body: unknown): AccessLevel | null {
  const levels = Object.keys(ALLOWED) as AccessLevel[]
  let needed: AccessLevel | null = null
  for (const message of Array.isArray(body) ? body : [body]) {
    const { method, params } = (message ?? {}) as { method?: unknown; params?: { name?: unknown } | null }
    if (method !== 'tools/call') continue
    const tool = hostedTools.find(({ name }) => name === params?.name)
    const level = levels.find((candidate) => !tool || ALLOWED[candidate].includes(tool.effect)) ?? 'full'
    if (!needed || levels.indexOf(level) > levels.indexOf(needed)) needed = level
  }
  return needed
}

export interface HostedCall {
  request: Request
  /** The parsed JSON body. The caller has already limited its size. */
  body: unknown
  access: AccessLevel
  appUrl: string
  sessions: SessionSource
  drafts: DraftStore
}

/**
 * Handles one request with its own server, transport and session, so nothing
 * can carry over to another user on the same instance.
 */
export async function serveHosted({ request, body, access, appUrl, sessions, drafts }: HostedCall): Promise<Response> {
  const server = createServer(
    { access, appUrl, toolsets: TOOLSETS }, new ApiClient(sessions), new FileAccess(),
    { version: HOSTED_VERSION, drafts, tools: hostedTools, signIn: RECONNECT },
  )
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  await server.connect(transport)
  const close = () => void server.close().catch(() => {})

  const response = await transport.handleRequest(request, { parsedBody: body })
  const headers = new Headers(response.headers)
  headers.set('cache-control', 'no-store')
  headers.set('x-accel-buffering', 'no')
  if (!response.body) {
    close()
    return new Response(null, { status: response.status, headers })
  }
  // Closing the server also cancels a tool that is still running after the client hangs up.
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  response.body.pipeTo(writable).catch(() => {}).finally(close)
  return new Response(readable, { status: response.status, headers })
}

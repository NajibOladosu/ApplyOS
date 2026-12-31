import { z } from 'zod'
import { AI_TIMEOUT_MS, type Row } from '../api.ts'
import { ApplyOSError } from '../errors.ts'
import {
  blockSchema, BLOCK_TYPES, blocksToDoc, blocksToText, checkDoc, docToBlocks, templateSchema,
  type ResumeBlock, type ResumeNode,
} from '../resume.ts'
import { defineTool, FileResult, id, type ToolContext } from '../tool.ts'
import { requireApplication, requireOne } from './shared.ts'

const VERSION_COLUMNS = 'id,document_id,application_id,version_name,version_number,template_id,source_format,is_original,is_starred,created_at'
const blocks = z.array(blockSchema).min(1).max(400).describe('The whole resume in order. Consecutive bullets form one list.')
const contentJson = z.record(z.string(), z.unknown()).describe('The whole resume as editor (TipTap) JSON.')
const draftId = z.uuid().describe('A draft returned by resume_tailor or resume_parse_text.')

interface Version extends Row {
  id: string
  document_id: string
  content_json: ResumeNode | null
  blocks: Array<{ type?: string; content?: string }> | null
}

/** Exactly one way of naming the resume content to work on. */
interface Source {
  versionId?: string | undefined
  draftId?: string | undefined
  blocks?: ResumeBlock[] | undefined
  contentJson?: Record<string, unknown> | undefined
}
const source = {
  versionId: id('Saved resume version').optional(),
  draftId: draftId.optional(),
  blocks: blocks.optional(),
  contentJson: contentJson.optional(),
}

async function resolve(args: Source, { api, drafts, signal }: ToolContext): Promise<{ content: ResumeNode; version: Version | null }> {
  requireOne({ versionId: args.versionId, draftId: args.draftId, blocks: args.blocks, contentJson: args.contentJson })
  if (args.blocks) return { content: checkDoc(blocksToDoc(args.blocks)), version: null }
  if (args.contentJson) return { content: checkDoc(args.contentJson), version: null }
  if (args.draftId) return { content: (await drafts.get((await api.user()).id, args.draftId)).content, version: null }

  const version = await api.selectOne<Version>('resume_versions', {
    select: `${VERSION_COLUMNS},content_json,blocks`, id: `eq.${args.versionId}`,
  }, 'The resume version', signal)
  const content = savedContent(version)
  if (!content) {
    throw new ApplyOSError('INVALID_INPUT', 'This version is an original upload without editable content. Get its structure with resume_load or resume_parse_text, then pass a draftId or blocks.')
  }
  return { content, version }
}

function savedContent(version: Version): ResumeNode | null {
  if (version.content_json) return version.content_json
  // Versions saved by the first editor hold a list of blocks instead.
  if (!Array.isArray(version.blocks) || version.blocks.length === 0) return null
  return blocksToDoc(version.blocks.map((block) => ({
    type: BLOCK_TYPES.find((type) => type === block.type) ?? 'paragraph',
    content: typeof block.content === 'string' ? block.content : '',
  })))
}

function present(content: ResumeNode, format: 'blocks' | 'text' | 'contentJson') {
  if (format === 'contentJson') return { contentJson: content }
  const simplified = docToBlocks(content)
  if (format === 'text') return { text: blocksToText(simplified.blocks) }
  return {
    blocks: simplified.blocks,
    ...(simplified.lossless ? {} : { note: 'Some formatting, such as links, mixed styles or numbered lists, is not shown in blocks. Use format "contentJson" to keep it when saving a changed copy.' }),
  }
}

const format = z.enum(['blocks', 'text', 'contentJson']).default('blocks').describe('"blocks" is easiest to edit. "contentJson" keeps all formatting.')

export const resumeTools = [
  defineTool({
    name: 'resume_versions_list',
    toolset: 'resumes',
    title: 'List resume versions',
    description: 'Lists the saved versions of a resume document, or the versions saved for an application. Version 1 is always the original upload.',
    effect: 'read',
    input: { documentId: id('Resume document').optional(), applicationId: id('Application').optional() },
    run: async (args, { api, signal }) => {
      requireOne({ documentId: args.documentId, applicationId: args.applicationId })
      return {
        versions: await api.select('resume_versions', {
          select: VERSION_COLUMNS, order: 'created_at.asc',
          ...(args.documentId ? { document_id: `eq.${args.documentId}` } : { application_id: `eq.${args.applicationId}` }),
        }, signal),
      }
    },
  }),
  defineTool({
    name: 'resume_load',
    toolset: 'resumes',
    title: 'Load resume content',
    description: 'Returns the content of a saved resume version. For an original DOCX upload the formatting is converted; for an original PDF or text upload you get plain text, which you can structure into blocks yourself or with resume_parse_text. Does not use AI.',
    effect: 'read',
    input: { versionId: id('Resume version'), format },
    run: async (args, { api, signal }) => {
      const version = await api.selectOne<Version>('resume_versions', {
        select: `${VERSION_COLUMNS},content_json,blocks`, id: `eq.${args.versionId}`,
      }, 'The resume version', signal)
      const { content_json: _content, blocks: _blocks, ...details } = version
      let content = savedContent(version)
      if (!content && version.source_format === 'docx') {
        const imported = await api.app<{ contentJson: ResumeNode }>('/api/editor/import-docx', {
          method: 'POST', json: { documentId: version.document_id }, signal, timeoutMs: 60_000,
        })
        content = imported.contentJson
      }
      if (content) return { version: details, ...present(content, args.format) }
      const document = await api.selectOne('documents', { select: 'extracted_text', id: `eq.${version.document_id}` }, 'The document', signal)
      return {
        version: details,
        text: document.extracted_text ?? '',
        note: document.extracted_text
          ? 'This original has no editable structure yet. The text was extracted from the uploaded file.'
          : 'No text could be read from this upload. It may be a scanned image.',
      }
    },
  }),
  defineTool({
    name: 'resume_parse_text',
    toolset: 'resumes',
    title: 'Structure resume text',
    description: 'Turns plain resume text, or an uploaded document\'s text, into headings, paragraphs and bullets without rewording it. If AI structuring fails, ApplyOS returns a simple line-based layout, so check the result.',
    effect: 'draft',
    usesAI: true,
    input: {
      documentId: id('Resume document').describe('The document this resume belongs to.'),
      text: z.string().trim().min(20).max(200_000).optional().describe('Defaults to the text extracted from the document.'),
      format,
    },
    run: async (args, { api, drafts, signal }) => {
      const document = await api.selectOne('documents', { select: 'extracted_text', id: `eq.${args.documentId}` }, 'The document', signal)
      const text = args.text ?? document.extracted_text
      if (typeof text !== 'string' || !text.trim()) throw new ApplyOSError('INVALID_INPUT', 'This document has no extracted text. Pass the text instead.')
      const result = await api.app<{ blocks: Array<{ type: string; content: string }> }>('/api/editor/parse-text', {
        method: 'POST', json: { extractedText: text }, signal, timeoutMs: AI_TIMEOUT_MS,
      })
      const content = blocksToDoc(result.blocks.map((block) => ({
        type: BLOCK_TYPES.find((type) => type === block.type) ?? 'paragraph', content: String(block.content ?? ''),
      })))
      const draft = await drafts.add((await api.user()).id, { documentId: args.documentId, applicationId: null, content, templateId: 'modern' })
      return { draftId: draft, ...present(content, args.format) }
    },
  }),
  defineTool({
    name: 'resume_rewrite_block',
    toolset: 'resumes',
    title: 'Rewrite one resume block',
    description: 'Improves the wording of a single bullet, heading or paragraph without adding facts. Nothing is saved.',
    effect: 'draft',
    usesAI: true,
    input: {
      content: z.string().trim().min(1).max(5000),
      type: z.enum([...BLOCK_TYPES, 'text']).default('text'),
      feedback: z.string().max(2000).optional().describe('What to improve, for example a Job Fit recommendation.'),
    },
    run: (args, { api, signal }) => api.app('/api/editor/ai-rewrite', {
      method: 'POST', json: { content: args.content, type: args.type, analysisFeedback: args.feedback }, signal, timeoutMs: AI_TIMEOUT_MS,
    }),
  }),
  defineTool({
    name: 'resume_tailor',
    toolset: 'resumes',
    title: 'Tailor a resume to a job',
    description: 'Proposes evidence-based edits that match a resume to an application\'s job description and reports every accepted and rejected edit. Nothing is saved: review it, then pass the draftId to resume_export or resume_save_version.',
    effect: 'draft',
    usesAI: true,
    input: {
      applicationId: id('Application'),
      documentId: id('Resume document'),
      ...source,
      recommendations: z.array(z.string().trim().min(1).max(500)).min(1).max(20).optional()
        .describe('Defaults to the recommendations of the newest saved Job Fit result for this document.'),
      mode: z.enum(['truthful', 'interview-prep']).default('truthful')
        .describe('"interview-prep" also adds a clearly separated list of related skills to study. Do not submit that version to employers.'),
      format,
    },
    run: async (args, context) => {
      const { api, drafts, signal } = context
      const { content, version } = await resolve(args, context)
      if (version && version.document_id !== args.documentId) {
        throw new ApplyOSError('INVALID_INPUT', 'That resume version belongs to a different document.')
      }
      const recommendations = args.recommendations ?? await savedRecommendations(args, context)
      const result = await api.app<{ contentJson: ResumeNode; report: unknown }>('/api/editor/apply-recommendations', {
        method: 'POST',
        json: {
          applicationId: args.applicationId, documentId: args.documentId, resumeVersionId: version?.id,
          contentJson: content, recommendations, mode: args.mode,
        },
        signal, timeoutMs: AI_TIMEOUT_MS,
      })
      const draft = await drafts.add((await api.user()).id, {
        documentId: args.documentId, applicationId: args.applicationId, content: result.contentJson, templateId: 'ats',
      })
      return { draftId: draft, report: result.report, ...present(result.contentJson, args.format) }
    },
  }),
  defineTool({
    name: 'resume_save_version',
    toolset: 'resumes',
    title: 'Save a new resume version',
    description: 'Saves resume content as a new version of a document. Existing versions and the original upload are never changed. Keep every fact true to the user\'s real experience.',
    effect: 'write',
    input: {
      documentId: id('Resume document'),
      applicationId: id('Application').optional().describe('The application this version is for.'),
      name: z.string().trim().min(1).max(100),
      draftId: draftId.optional(), blocks: blocks.optional(), contentJson: contentJson.optional(),
      templateId: templateSchema.optional().describe('Defaults to the draft\'s template, or "modern".'),
    },
    run: async (args, context) => {
      requireOne({ draftId: args.draftId, blocks: args.blocks, contentJson: args.contentJson })
      const { api, drafts } = context
      const { id: userId } = await api.user()
      const draft = args.draftId ? await drafts.get(userId, args.draftId) : null
      if (draft && draft.documentId !== args.documentId) throw new ApplyOSError('INVALID_INPUT', 'That draft belongs to a different document.')
      const { content } = await resolve(args, context)
      const applicationId = args.applicationId ?? draft?.applicationId ?? null
      const [original] = await Promise.all([
        api.selectOne('resume_versions', { select: 'source_format', document_id: `eq.${args.documentId}`, is_original: 'eq.true' }, 'The resume document'),
        applicationId ? requireApplication(context, applicationId) : null,
      ])
      const [version] = await api.insert('resume_versions', {
        user_id: userId, document_id: args.documentId, parent_document_id: args.documentId, application_id: applicationId,
        version_name: args.name, content_json: checkDoc(content), template_id: args.templateId ?? draft?.templateId ?? 'modern',
        source_format: original.source_format, is_original: false,
      })
      return { versionId: version?.id, versionNumber: version?.version_number, name: version?.version_name }
    },
  }),
  defineTool({
    name: 'resume_detect_layout',
    toolset: 'resumes',
    title: 'Detect resume layout',
    description: 'Estimates the column count, photo and sidebar of an uploaded PDF and suggests a template. Does not use AI. Other file types return a default.',
    effect: 'read',
    input: { documentId: id('Resume document') },
    run: (args, { api, signal }) => api.app('/api/editor/detect-layout', { method: 'POST', json: args, signal, timeoutMs: 60_000 }),
  }),
  defineTool({
    name: 'resume_export',
    toolset: 'resumes',
    title: 'Export resume as PDF or DOCX',
    description: 'Creates a PDF or DOCX. With saveToFolder the file is written to the user\'s APPLYOS_FILES_DIR folder (an existing file is never replaced); otherwise it is returned as an embedded file, which some clients cannot display.',
    effect: 'draft',
    input: {
      ...source,
      fileType: z.enum(['pdf', 'docx']),
      fileName: z.string().regex(/^[\w][\w .-]{0,99}$/, 'Use letters, digits, spaces, dots, dashes or underscores.').default('resume'),
      templateId: templateSchema.optional().describe('PDF only. Defaults to the template of the version or draft.'),
      fitToOnePage: z.boolean().default(false).describe('PDF only. Tries denser layouts; check pageCount for the outcome.'),
      marginsMm: z.strictObject({
        top: z.number().min(0).max(50), right: z.number().min(0).max(50), bottom: z.number().min(0).max(50), left: z.number().min(0).max(50),
      }).optional(),
      saveToFolder: z.boolean().default(false),
    },
    run: async (args, context) => {
      const { api, drafts, files, signal } = context
      if (args.saveToFolder && !files.enabled) {
        throw new ApplyOSError('CONFIG', 'Saving is disabled. The user can set APPLYOS_FILES_DIR to a dedicated folder in the MCP client configuration.')
      }
      const { content, version } = await resolve(args, context)
      const draftTemplate = args.draftId ? (await drafts.get((await api.user()).id, args.draftId)).templateId : undefined
      const templateId = args.templateId ?? draftTemplate ?? templateSchema.catch('modern').parse(version?.template_id)
      const margins = args.marginsMm ?? (templateId === 'ats' ? { top: 12, right: 14, bottom: 12, left: 14 } : undefined)
      const response = await api.appResponse(`/api/editor/export-${args.fileType}`, {
        method: 'POST',
        json: {
          contentJson: content, fileName: args.fileName, templateId, fitToOnePage: args.fitToOnePage,
          docSettings: margins && { marginTopMm: margins.top, marginRightMm: margins.right, marginBottomMm: margins.bottom, marginLeftMm: margins.left },
        },
        signal, timeoutMs: 90_000,
      })
      const bytes = Buffer.from(await response.arrayBuffer())
      // An unexpected page, such as a login screen, must not be saved as a resume.
      const signature = args.fileType === 'pdf' ? '%PDF' : 'PK\x03\x04'
      if (bytes.subarray(0, 4).toString('latin1') !== signature) throw new ApplyOSError('SERVER_ERROR', 'ApplyOS did not return a valid file.')
      const pages = Number(response.headers.get('x-resume-page-count'))
      const details = {
        bytes: bytes.length,
        ...(args.fileType === 'pdf' ? { templateId, ...(pages ? { pageCount: pages } : {}) } : {}),
      }
      const name = `${args.fileName.replace(new RegExp(`\\.${args.fileType}$`, 'i'), '')}.${args.fileType}`
      if (args.saveToFolder) return { savedTo: await files.save(args.fileName, args.fileType, bytes), ...details }
      const mimeType = args.fileType === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      return new FileResult({ fileName: name, ...details }, { name, mimeType, bytes })
    },
  }),
]

async function savedRecommendations(args: { applicationId: string; documentId: string }, { api, signal }: ToolContext): Promise<string[]> {
  const [analysis] = await api.select<{ analysis_result?: { recommendations?: unknown } }>('document_analyses', {
    select: 'analysis_result', application_id: `eq.${args.applicationId}`, document_id: `eq.${args.documentId}`,
    analysis_status: 'eq.success', order: 'updated_at.desc', limit: '1',
  }, signal)
  const saved = analysis?.analysis_result?.recommendations
  const usable = Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : []
  if (usable.length === 0) {
    throw new ApplyOSError('INVALID_INPUT', 'There are no saved recommendations for this resume and job. Run job_fit_analyze first, or pass recommendations.')
  }
  return usable.slice(0, 20).map((item) => item.trim().slice(0, 500))
}

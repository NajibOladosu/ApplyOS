import { z } from 'zod'
import { AI_TIMEOUT_MS, type Row } from '../api.js'
import { ApplyOSError } from '../errors.js'
import { DOCUMENT_TYPES } from '../files.js'
import { defineTool, id, quoted } from '../tool.js'
import { definedOnly, DOCUMENT_COLUMNS } from './shared.js'

const MAX_FILE_BYTES = 25 * 1024 * 1024
const line = z.string().max(500)
const long = z.string().max(5000)
const lines = z.array(line).max(200)

export const documentFile = z.strictObject({
  fileName: z.string().min(1).max(200).describe('Plain file name with extension: pdf, docx, doc, txt, md or json.'),
  text: z.string().max(1_000_000).optional().describe('Content of a .txt, .md or .json file.'),
  contentBase64: z.string().max(36_000_000).optional().describe('Content of any supported file.'),
  localFile: z.boolean().optional().describe('Read fileName from the folder the user set in APPLYOS_FILES_DIR.'),
}).describe('Provide exactly one of text, contentBase64 or localFile.')

/** The shape that ApplyOS AI saves and that every other feature reads. */
const parsedDocument = z.strictObject({
  education: z.array(z.strictObject({ institution: line, degree: line, field: line, start_date: line, end_date: line, description: long })).max(30),
  experience: z.array(z.strictObject({ company: line, role: line, start_date: line, end_date: line, description: long })).max(60),
  projects: z.array(z.strictObject({
    name: line, description: long, technologies: lines.optional(), start_date: line.optional(), end_date: line.optional(),
  })).max(60),
  skills: z.strictObject({ technical: lines, soft: lines, other: lines }),
  achievements: z.array(long).max(60),
  certifications: z.array(z.strictObject({ name: line, issuer: line, date: line })).max(60),
  keywords: lines,
  raw_highlights: z.array(long).max(60),
})

const report = z.strictObject({
  documentType: line,
  overallScore: z.number().min(0).max(10),
  overallAssessment: long,
  categories: z.array(z.strictObject({
    name: line, score: z.number().min(0).max(10), strengths: z.array(long).max(20), improvements: z.array(long).max(20),
  })).max(12),
})

const force = z.boolean().default(false).describe('Run AI again even if a saved result exists, and replace it.')

export const documentTools = [
  defineTool({
    name: 'documents_list',
    toolset: 'documents',
    title: 'List documents',
    description: 'Lists uploaded resumes, cover letters and other documents, newest first, with their IDs and analysis status.',
    effect: 'read',
    input: {
      search: z.string().trim().min(1).max(100).optional().describe('Matches the file name.'),
      limit: z.number().int().min(1).max(100).default(25),
      offset: z.number().int().min(0).default(0),
    },
    run: async (args, { api, signal }) => {
      const documents = await api.select('documents', {
        select: DOCUMENT_COLUMNS, order: 'created_at.desc,id.asc', limit: String(args.limit), offset: String(args.offset),
        ...(args.search ? { or: `(file_name.ilike.${quoted(`*${args.search}*`)})` } : {}),
      }, signal)
      return { documents, nextOffset: documents.length === args.limit ? args.offset + args.limit : null }
    },
  }),
  defineTool({
    name: 'documents_get',
    toolset: 'documents',
    title: 'Read a document',
    description: 'Returns a document\'s extracted text (in pages), structured analysis, report and summary. Use it to work from the user\'s real experience.',
    effect: 'read',
    input: {
      documentId: id('Document'),
      include: z.array(z.enum(['text', 'analysis', 'report', 'summary'])).min(1).default(['text', 'analysis']),
      textOffset: z.number().int().min(0).default(0),
      textLimit: z.number().int().min(1000).max(50_000).default(20_000),
    },
    run: async (args, { api, signal }) => {
      const columns: Record<string, string> = { text: 'extracted_text', analysis: 'parsed_data', report: 'report', summary: 'summary' }
      const { extracted_text: extracted, ...document } = await api.selectOne('documents', {
        select: [DOCUMENT_COLUMNS, ...new Set(args.include.map((part) => columns[part]))].join(','), id: `eq.${args.documentId}`,
      }, 'The document', signal)
      if (!args.include.includes('text')) return { document }
      const text = typeof extracted === 'string' ? extracted : ''
      const end = args.textOffset + args.textLimit
      return { document, text: text.slice(args.textOffset, end), textLength: text.length, nextTextOffset: end < text.length ? end : null }
    },
  }),
  defineTool({
    name: 'documents_upload',
    toolset: 'documents',
    title: 'Upload documents',
    description: 'Uploads 1 to 5 files, each up to 25 MB, to the user\'s ApplyOS documents and analyzes them with AI. The hosted app may refuse requests above about 4.5 MB. Upload only files the user chose.',
    effect: 'write',
    usesAI: true,
    input: { files: z.array(documentFile).min(1).max(5) },
    run: async (args, { api, files, signal }) => {
      const loaded = await Promise.all(args.files.map((file) => files.load(file, DOCUMENT_TYPES, MAX_FILE_BYTES)))
      const form = () => {
        const data = new FormData()
        for (const file of loaded) data.append('files', new File([new Uint8Array(file.bytes)], file.name, { type: file.mimeType }))
        return data
      }
      const result = await api.app<{ documents: Row[] }>('/api/documents/upload', { method: 'POST', form, signal, timeoutMs: AI_TIMEOUT_MS })
        .catch((error: unknown) => {
          // The route stores each file before it runs AI, so an AI failure can leave files behind.
          if (error instanceof ApplyOSError && ['AI_UNAVAILABLE', 'SERVER_ERROR', 'INVALID_INPUT'].includes(error.code) && loaded.length > 0) {
            throw new ApplyOSError(error.code, `${error.message} Some files may already be saved. Check documents_list before uploading again.`)
          }
          throw error
        })
      return {
        documents: result.documents.map((document) => ({
          id: document.id, fileName: document.file_name, analyzed: document.parsed_data !== null, profileReady: document.profile_ready,
        })),
        notSaved: loaded.length - result.documents.length,
      }
    },
  }),
  defineTool({
    name: 'documents_analyze',
    toolset: 'documents',
    title: 'Analyze a document',
    description: 'Extracts education, experience, skills and more from a document and saves the result. Returns the saved result unless force is true. If an earlier run failed midway, the document can show "pending" for five minutes; force retries it at once.',
    effect: 'write',
    destructive: true,
    usesAI: true,
    input: { documentId: id('Document'), force },
    run: (args, { api, signal }) => api.app('/api/documents/reprocess', {
      method: 'POST', json: { id: args.documentId, force: args.force }, signal, timeoutMs: AI_TIMEOUT_MS,
    }),
  }),
  defineTool({
    name: 'documents_report',
    toolset: 'documents',
    title: 'Get a document report',
    description: 'Scores a document on quality, structure, ATS compatibility, clarity, achievements and keywords, and saves the report. Returns the saved report unless force is true.',
    effect: 'write',
    destructive: true,
    usesAI: true,
    input: { documentId: id('Document'), force },
    run: (args, { api, signal }) => api.app(`/api/documents/${args.documentId}/report`, {
      method: 'POST', json: { force: args.force }, signal, timeoutMs: AI_TIMEOUT_MS,
    }),
  }),
  defineTool({
    name: 'documents_summarize',
    toolset: 'documents',
    title: 'Summarize a document',
    description: 'Writes and saves a short summary of a document. Returns the saved summary unless force is true.',
    effect: 'write',
    destructive: true,
    usesAI: true,
    input: { documentId: id('Document'), force },
    run: (args, { api, signal }) => api.app(`/api/documents/${args.documentId}/summary`, {
      method: 'POST', json: { force: args.force }, signal, timeoutMs: AI_TIMEOUT_MS,
    }),
  }),
  defineTool({
    name: 'documents_save_analysis',
    toolset: 'documents',
    title: 'Save your own document analysis',
    description: 'Saves an analysis, report or summary that you wrote after reading the document, without using ApplyOS AI. Each part you pass replaces the saved one. Copy facts exactly; use an empty string for unknown values. Dates should be YYYY-MM or "Present".',
    effect: 'write',
    destructive: true,
    input: { documentId: id('Document'), analysis: parsedDocument.optional(), report: report.optional(), summary: z.string().min(1).max(5000).optional() },
    run: async (args, { api }) => {
      const now = new Date().toISOString()
      const changes = definedOnly({
        ...(args.analysis ? { parsed_data: args.analysis, parsed_at: now, analysis_status: 'success', analysis_error: null } : {}),
        ...(args.report ? { report: args.report, report_generated_at: now } : {}),
        ...(args.summary ? { summary: args.summary, summary_generated_at: now } : {}),
      })
      if (args.analysis) {
        // Contact details found by an earlier analysis feed the profile, so carry them over.
        const current = await api.selectOne<{ parsed_data: Row | null }>('documents', { select: 'parsed_data', id: `eq.${args.documentId}` }, 'The document')
        const details = current.parsed_data?.application_details
        if (details) changes.parsed_data = { ...args.analysis, application_details: details }
      }
      return { document: await api.update('documents', { id: `eq.${args.documentId}`, select: DOCUMENT_COLUMNS }, changes, 'The document') }
    },
  }),
]

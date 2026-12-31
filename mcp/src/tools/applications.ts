import { z } from 'zod'
import { AI_TIMEOUT_MS } from '../api.ts'
import { ApplyOSError } from '../errors.ts'
import { defineTool, id, inList, quoted, type ToolContext } from '../tool.ts'
import {
  APPLICATION_COLUMNS, definedOnly, DOCUMENT_COLUMNS, linkDocuments, refuseDuplicateUrl, requireApplication,
  requireDocuments, requireOne, safeMessage,
} from './shared.ts'

const status = z.enum(['draft', 'submitted', 'in_review', 'interview', 'offer', 'rejected'])
const priority = z.enum(['low', 'medium', 'high'])
const type = z.enum(['job', 'scholarship', 'internship', 'other'])
const title = z.string().trim().min(1).max(300)
const company = z.string().trim().max(200)
const webUrl = z.url({ protocol: /^https?$/ }).max(2048)
const deadline = z.iso.datetime({ offset: true }).or(z.iso.date()).describe('ISO date or date-time.')
const jobDescription = z.string().max(50_000)
const instructions = z.string().max(2000).describe('Extra guidance such as tone, length or what to emphasise.')
const allowDuplicate = z.boolean().default(false).describe('Creates it even if an application with the same URL exists.')
const keywords = z.array(z.string().trim().min(1).max(200)).max(60)
const points = z.array(z.string().trim().min(1).max(1000)).max(20)

export const applicationTools = [
  defineTool({
    name: 'applications_list',
    toolset: 'applications',
    title: 'List applications',
    description: 'Lists tracked applications, newest first, with the IDs that other tools need.',
    effect: 'read',
    input: {
      search: z.string().trim().min(1).max(100).optional().describe('Matches the title or company.'),
      status: status.optional(),
      includeArchived: z.boolean().default(false),
      limit: z.number().int().min(1).max(100).default(25),
      offset: z.number().int().min(0).default(0),
    },
    run: async (args, { api, signal }) => {
      const pattern = args.search && quoted(`*${args.search}*`)
      const applications = await api.select('applications', {
        select: APPLICATION_COLUMNS,
        order: 'created_at.desc,id.asc',
        limit: String(args.limit),
        offset: String(args.offset),
        ...(args.status ? { status: `eq.${args.status}` } : {}),
        ...(args.includeArchived ? {} : { archived: 'eq.false' }),
        ...(pattern ? { or: `(title.ilike.${pattern},company.ilike.${pattern})` } : {}),
      }, signal)
      return { applications, nextOffset: applications.length === args.limit ? args.offset + args.limit : null }
    },
  }),
  defineTool({
    name: 'application_context',
    toolset: 'applications',
    title: 'Get application context',
    description: 'Returns one application with its job description, cover letters, questions, linked documents, Job Fit results and interview sessions. This is the background for writing or assessing an application without ApplyOS AI.',
    effect: 'read',
    input: { applicationId: id('Application') },
    run: async ({ applicationId }, context) => {
      const { api, signal } = context
      const filter = `eq.${applicationId}`
      const [application, questions, links, jobFit, interviews] = await Promise.all([
        requireApplication(context, applicationId, `${APPLICATION_COLUMNS},job_description,ai_cover_letter,manual_cover_letter`),
        api.select('questions', { select: 'id,question_text,ai_answer,manual_answer', application_id: filter, order: 'created_at.asc' }, signal),
        api.select('application_documents', { select: 'document_id', application_id: filter }, signal),
        api.select('document_analyses', {
          select: 'document_id,resume_version_id,analysis_status,analysis_result,updated_at',
          application_id: filter, order: 'updated_at.desc', limit: '5',
        }, signal),
        api.select('interview_sessions', {
          select: 'id,session_type,difficulty,status,total_questions,answered_questions,average_score,started_at',
          application_id: filter, order: 'started_at.desc', limit: '10',
        }, signal),
      ])
      const documents = links.length === 0 ? [] : await api.select('documents', {
        select: DOCUMENT_COLUMNS, id: inList(links.map((link) => String(link.document_id))),
      }, signal)
      return { application, questions, documents, jobFit, interviews }
    },
  }),
  defineTool({
    name: 'applications_create',
    toolset: 'applications',
    title: 'Create application',
    description: 'Tracks a new application and optionally links documents to it. It does not submit anything to an employer.',
    effect: 'write',
    input: {
      title, company: company.optional(), url: webUrl.optional(), jobDescription: jobDescription.optional(),
      status: status.default('draft'), priority: priority.default('medium'), type: type.default('job'),
      deadline: deadline.optional(),
      documentIds: z.array(z.uuid()).max(20).default([]),
      allowDuplicate,
    },
    run: async (args, context) => {
      await refuseDuplicateUrl(context, args.url, args.allowDuplicate)
      if (args.documentIds.length > 0) await requireDocuments(context.api, args.documentIds)
      const { id: userId } = await context.api.user()
      const [application] = await context.api.insert('applications', {
        user_id: userId, title: args.title, company: args.company ?? null, url: args.url ?? null,
        job_description: args.jobDescription ?? null, status: args.status, priority: args.priority,
        type: args.type, deadline: args.deadline ?? null,
      })
      const applicationId = String(application?.id)
      const warnings: string[] = []
      if (args.documentIds.length > 0) {
        await linkDocuments(context, applicationId, args.documentIds).catch((error: unknown) => {
          warnings.push(`The application was created, but documents were not linked: ${safeMessage(error)}`)
        })
      }
      return { applicationId, warnings }
    },
  }),
  defineTool({
    name: 'applications_update',
    toolset: 'applications',
    title: 'Update application',
    description: 'Changes only the given fields; null clears an optional field. manualCoverLetter holds a letter that ApplyOS AI did not write. A status change here does not send the email the website may send.',
    effect: 'write',
    destructive: true,
    input: {
      applicationId: id('Application'),
      title: title.optional(), company: company.nullable().optional(), url: webUrl.nullable().optional(),
      jobDescription: jobDescription.nullable().optional(), status: status.optional(), priority: priority.optional(),
      type: type.optional(), deadline: deadline.nullable().optional(), archived: z.boolean().optional(),
      manualCoverLetter: z.string().max(20_000).nullable().optional(),
    },
    run: async (args, { api }) => {
      const changes = definedOnly({
        title: args.title, company: args.company, url: args.url, job_description: args.jobDescription,
        status: args.status, priority: args.priority, type: args.type, deadline: args.deadline,
        archived: args.archived, manual_cover_letter: args.manualCoverLetter,
      })
      const saved = await api.update('applications', { id: `eq.${args.applicationId}`, select: APPLICATION_COLUMNS }, changes, 'The application')
      return { application: saved, changed: Object.keys(changes) }
    },
  }),
  defineTool({
    name: 'applications_link_documents',
    toolset: 'applications',
    title: 'Link documents to application',
    description: 'Adds or removes links between an application and documents. ApplyOS AI uses the linked documents as background. Documents themselves are not deleted.',
    effect: 'write',
    input: {
      applicationId: id('Application'),
      add: z.array(z.uuid()).max(20).default([]).describe('Document IDs to link.'),
      remove: z.array(z.uuid()).max(20).default([]).describe('Document IDs to unlink.'),
    },
    run: async (args, context) => {
      if (args.add.length + args.remove.length === 0) throw new ApplyOSError('INVALID_INPUT', 'Provide document IDs to add or remove.')
      await requireApplication(context, args.applicationId)
      if (args.add.length > 0) await linkDocuments(context, args.applicationId, args.add)
      if (args.remove.length > 0) {
        await context.api.remove('application_documents', { application_id: `eq.${args.applicationId}`, document_id: inList(args.remove) })
      }
      const links = await context.api.select('application_documents', { select: 'document_id', application_id: `eq.${args.applicationId}` })
      return { linkedDocumentIds: links.map((link) => link.document_id) }
    },
  }),
  defineTool({
    name: 'job_parse',
    toolset: 'applications',
    title: 'Read a job posting',
    description: 'Extracts the title, company and job description from a posting URL or pasted text. ApplyOS fetches the URL. Pages that need a login or JavaScript usually cannot be read by URL; pasted text avoids that.',
    effect: 'draft',
    usesAI: true,
    input: { url: webUrl.optional(), text: z.string().trim().min(20).max(50_000).optional() },
    run: (args, { api, signal }) => {
      requireOne({ url: args.url, text: args.text })
      return api.app('/api/apply-kit/parse', { method: 'POST', json: args, signal, timeoutMs: AI_TIMEOUT_MS })
    },
  }),
  defineTool({
    name: 'job_summarize',
    toolset: 'applications',
    title: 'Summarize a job description',
    description: 'Condenses a job into responsibilities, must-haves, nice-to-haves and red flags. ApplyOS reads the first 6,000 characters.',
    effect: 'draft',
    usesAI: true,
    input: { applicationId: id('Application').optional(), jobDescription: jobDescription.min(20).optional() },
    run: async (args, context) => context.api.app('/api/ai/summarize-jd', {
      method: 'POST', json: { jobDescription: await jobText(args, context) }, signal: context.signal, timeoutMs: AI_TIMEOUT_MS,
    }),
  }),
  defineTool({
    name: 'apply_kit_run',
    toolset: 'applications',
    title: 'Run Apply Kit',
    description: 'Reads a job posting, creates the application, links a resume, then runs Job Fit and writes a cover letter. If a later step fails, the application is kept and the failure is listed in "errors". job_fit_analyze and cover_letter_generate run those steps again for the existing application, while a repeated apply_kit_run starts over.',
    effect: 'write',
    usesAI: true,
    input: {
      url: webUrl.optional(),
      text: z.string().trim().min(20).max(50_000).optional(),
      documentId: id('Resume document'),
      analysis: z.boolean().default(true),
      coverLetter: z.boolean().default(true),
      coverLetterInstructions: instructions.optional(),
      allowDuplicate,
    },
    run: async (args, context) => {
      requireOne({ url: args.url, text: args.text })
      const { api, signal, progress } = context
      const total = 2 + Number(args.analysis) + Number(args.coverLetter)
      const post = (path: string, json: unknown) => api.app(path, { method: 'POST', json, signal, timeoutMs: AI_TIMEOUT_MS })

      // Cheap checks first, so a wrong ID does not cost an AI request.
      await requireDocuments(api, [args.documentId])
      await refuseDuplicateUrl(context, args.url, args.allowDuplicate)

      progress('Reading the job posting', 0, total)
      const job = await post('/api/apply-kit/parse', args.url ? { url: args.url } : { text: args.text })

      progress('Creating the application', 1, total)
      const { id: userId } = await api.user()
      const [application] = await api.insert('applications', {
        user_id: userId, title: job.title, company: job.company, job_description: job.job_description, url: args.url ?? null, status: 'draft',
      })
      const applicationId = String(application?.id)
      const result: Record<string, unknown> = { applicationId, job: { title: job.title, company: job.company } }
      const errors: Record<string, string> = {}
      const step = async (name: string, work: () => Promise<unknown>) => {
        try {
          result[name] = await work()
        } catch (error) {
          errors[name] = safeMessage(error)
        }
      }

      await step('linkedDocumentId', async () => {
        await linkDocuments(context, applicationId, [args.documentId])
        return args.documentId
      })
      if (args.analysis) {
        progress('Running Job Fit', 2, total)
        await step('jobFit', async () => (await post('/api/applications/analyze', { applicationId, documentId: args.documentId })).analysis)
      }
      if (args.coverLetter) {
        progress('Writing the cover letter', total - 1, total)
        await step('coverLetter', async () =>
          (await post('/api/cover-letter/generate', { applicationId, instructions: args.coverLetterInstructions })).coverLetter)
      }
      return { ...result, errors }
    },
  }),
  defineTool({
    name: 'job_fit_analyze',
    toolset: 'applications',
    title: 'Analyze Job Fit',
    description: 'Scores a resume version against the application\'s job description and saves the result, replacing any earlier result for that version. Uses the original upload unless resumeVersionId is given.',
    effect: 'write',
    destructive: true,
    usesAI: true,
    input: { applicationId: id('Application'), documentId: id('Resume document'), resumeVersionId: id('Resume version').optional() },
    run: (args, { api, signal }) => api.app('/api/applications/analyze', { method: 'POST', json: args, signal, timeoutMs: AI_TIMEOUT_MS }),
  }),
  defineTool({
    name: 'job_fit_save',
    toolset: 'applications',
    title: 'Save your own Job Fit result',
    description: 'Saves the given Job Fit assessment, without using ApplyOS AI. It replaces any earlier result for that resume version. ApplyOS does not check the assessment against the resume or the job description.',
    effect: 'write',
    destructive: true,
    input: {
      applicationId: id('Application'), documentId: id('Resume document'),
      resumeVersionId: id('Resume version').optional().describe('Defaults to the original upload.'),
      score: z.number().min(0).max(100),
      matchingKeywords: keywords, missingKeywords: keywords, strengths: points, weaknesses: points, recommendations: points,
    },
    run: async (args, context) => {
      const { applicationId, documentId, resumeVersionId, ...analysis } = args
      const [version] = await Promise.all([
        context.api.selectOne('resume_versions', {
          select: 'id', document_id: `eq.${documentId}`,
          ...(resumeVersionId ? { id: `eq.${resumeVersionId}` } : { is_original: 'eq.true' }),
        }, 'The resume version'),
        requireApplication(context, applicationId),
      ])
      const now = new Date().toISOString()
      await context.api.insert('document_analyses', {
        application_id: applicationId, document_id: documentId, resume_version_id: version.id,
        analysis_result: analysis, analysis_status: 'success', summary_generated_at: now, updated_at: now,
      }, { onConflict: 'application_id,resume_version_id', merge: true })
      await context.api.update('applications', { id: `eq.${applicationId}`, select: 'id' }, {
        last_analyzed_document_id: documentId, last_analyzed_resume_version_id: version.id,
      }, 'The application')
      return { saved: true, resumeVersionId: version.id }
    },
  }),
  defineTool({
    name: 'job_fit_quick_check',
    toolset: 'applications',
    title: 'Quick compatibility check',
    description: 'Gives a fast score and tips for a job without saving anything. ApplyOS compares the first 4,000 characters of each side; job_fit_analyze gives the full result.',
    effect: 'draft',
    usesAI: true,
    input: {
      applicationId: id('Application').optional(), jobDescription: jobDescription.min(20).optional(),
      documentId: id('Resume document').optional().describe('Defaults to the newest analyzed document.'),
    },
    run: async (args, context) => {
      const text = await jobText(args, context)
      // The route silently falls back to another resume, so check the requested one first.
      if (args.documentId) await requireDocuments(context.api, [args.documentId])
      return context.api.app('/api/ai/compatibility', {
        method: 'POST', json: { jobDescription: text, documentId: args.documentId }, signal: context.signal, timeoutMs: AI_TIMEOUT_MS,
      })
    },
  }),
  defineTool({
    name: 'cover_letter_generate',
    toolset: 'applications',
    title: 'Generate cover letter',
    description: 'Writes a cover letter and saves it as the application\'s AI cover letter, replacing the previous one. A manual cover letter is not touched. Uses the linked documents, or the newest analyzed document if none are linked.',
    effect: 'write',
    destructive: true,
    usesAI: true,
    input: { applicationId: id('Application'), instructions: instructions.optional() },
    run: async (args, { api, signal }) => {
      const result = await api.app('/api/cover-letter/generate', { method: 'POST', json: args, signal, timeoutMs: AI_TIMEOUT_MS })
      return { applicationId: args.applicationId, coverLetter: result.coverLetter }
    },
  }),
]

async function jobText(args: { applicationId?: string; jobDescription?: string }, context: ToolContext): Promise<string> {
  requireOne({ applicationId: args.applicationId, jobDescription: args.jobDescription })
  if (args.jobDescription) return args.jobDescription
  const { job_description: text } = await requireApplication(context, args.applicationId!, 'job_description')
  if (typeof text !== 'string' || !text.trim()) {
    throw new ApplyOSError('INVALID_INPUT', 'This application has no job description. Add one with applications_update.')
  }
  return text
}

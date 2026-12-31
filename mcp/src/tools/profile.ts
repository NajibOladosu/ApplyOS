import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AI_TIMEOUT_MS, type Row } from '../api.ts'
import { ApplyOSError } from '../errors.ts'
import { DOCUMENT_TYPES } from '../files.ts'
import { defineTool, id, type ToolContext } from '../tool.ts'
import { requireOne } from './shared.ts'
import { documentFile } from './documents.ts'

const short = z.string().max(500)
const long = z.string().max(10_000)
const yesNo = z.boolean().nullable().describe('null means not answered.')
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.').or(z.literal(''))
const strings = <Key extends string>(keys: readonly Key[], value = short) =>
  z.strictObject(Object.fromEntries(keys.map((key) => [key, value])) as Record<Key, typeof value>).partial()

/** Mirrors `AutofillProfile` in types/autofill.ts, without demographics and document choices. */
const profileChanges = z.strictObject({
  identity: strings(['firstName', 'middleName', 'lastName', 'preferredName', 'pronouns']),
  contact: strings(['email', 'phone', 'phoneCountryCode', 'addressLine1', 'addressLine2', 'city', 'state', 'postalCode', 'country']),
  links: strings(['linkedin', 'github', 'portfolio', 'website', 'twitter']),
  work: strings([
    'currentCompany', 'currentTitle', 'yearsExperience', 'monthsExperience', 'noticePeriod', 'availableStartDate',
    'desiredSalary', 'salaryCurrency', 'currentSalary',
  ]),
  eligibility: z.strictObject({
    workAuthorization: short, requiresSponsorship: yesNo, willingToRelocate: yesNo, isOver18: yesNo,
    backgroundCheckConsent: yesNo, securityClearance: short, nonCompete: yesNo,
  }).partial(),
  education: strings(['school', 'degree', 'fieldOfStudy', 'graduationYear', 'gpa', 'educationLevel']),
  openEnded: strings([
    'coverLetterText', 'whyCompany', 'whyRole', 'additionalInfo', 'salaryExpectationText', 'howDidYouHear',
    'referralName', 'previousEmployee', 'previousApplicant',
  ], long),
  skills: long, certifications: long, languages: long,
  experience: z.array(z.strictObject({
    company: short, title: short, location: short.optional(), startDate: month.optional(), endDate: month.optional(),
    current: z.boolean().optional(), description: long.optional(),
  })).max(60).describe('Replaces the whole list.'),
  educationHistory: z.array(z.strictObject({
    school: short, degree: short.optional(), fieldOfStudy: short.optional(), startYear: short.optional(), endYear: short.optional(), gpa: short.optional(),
  })).max(30).describe('Replaces the whole list.'),
  screeningAnswers: z.array(z.strictObject({ question: long.min(1), answer: long })).max(50)
    .describe('Remembered answers for recurring questions. Adds each one, or replaces the answer to the same question.'),
}).partial()
type ProfileChanges = z.infer<typeof profileChanges>

interface Screening { id: string; question: string; answer: string; category?: string; updatedAt: string }

const record = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {})
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : [])

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && value.length === 0)
}

/** Returns the merged profile. Everything not named in `changes` stays exactly as stored. */
export function mergeProfile(current: Row, changes: ProfileChanges, onlyFillBlank: boolean): { profile: Row; changed: string[]; kept: string[] } {
  const profile: Row = { ...current, version: 1 }
  const changed: string[] = []
  const kept: string[] = []
  const set = (target: Row, key: string, value: unknown, label: string) => {
    if (value === undefined || JSON.stringify(target[key]) === JSON.stringify(value)) return
    if (onlyFillBlank && !isBlank(target[key])) {
      kept.push(label)
      return
    }
    target[key] = value
    changed.push(label)
  }

  const { experience, educationHistory, screeningAnswers, ...rest } = changes
  for (const [section, value] of Object.entries(rest)) {
    if (typeof value !== 'object') {
      set(profile, section, value, section)
      continue
    }
    const target = { ...record(current[section]) }
    for (const [key, entry] of Object.entries(value)) set(target, key, entry, `${section}.${key}`)
    profile[section] = target
  }
  set(profile, 'experience', experience?.map((entry) => ({ id: randomUUID(), ...entry })), 'experience')
  set(profile, 'educationHistory', educationHistory?.map((entry) => ({ id: randomUUID(), ...entry })), 'educationHistory')

  if (screeningAnswers) {
    const screening = [...list<Screening>(current.screening)]
    for (const { question, answer } of screeningAnswers) {
      const index = screening.findIndex((entry) => entry.question?.trim().toLowerCase() === question.trim().toLowerCase())
      const existing = screening[index]
      if (existing && onlyFillBlank && !isBlank(existing.answer)) {
        kept.push(`screening: ${question.slice(0, 60)}`)
        continue
      }
      const entry = { ...existing, id: existing?.id ?? randomUUID(), question, answer, updatedAt: new Date().toISOString() }
      if (existing) screening[index] = entry
      else screening.push(entry)
      changed.push(`screening: ${question.slice(0, 60)}`)
    }
    profile.screening = screening
  }
  return { profile, changed, kept }
}

async function readProfile({ api, signal }: ToolContext) {
  const { id: userId } = await api.user()
  return api.selectOne<{ id: string; name: string | null; email: string; autofill_profile: unknown; updated_at: string | null }>(
    'users', { select: 'id,name,email,autofill_profile,updated_at', id: `eq.${userId}` }, 'The profile', signal,
  )
}

/** Demographic answers are never needed for writing tasks, so the model does not see them. */
function withoutDemographics(value: unknown): Row {
  const { eeo: _demographics, ...profile } = record(value)
  return profile
}

export const profileTools = [
  defineTool({
    name: 'profile_get',
    toolset: 'profile',
    title: 'Get application profile',
    description: 'Returns the profile that the browser extension uses to fill application forms: contact details, work history, eligibility and remembered answers. Demographic answers are left out.',
    effect: 'read',
    input: {},
    run: async (_args, context) => {
      const user = await readProfile(context)
      return { name: user.name, email: user.email, profile: withoutDemographics(user.autofill_profile) }
    },
  }),
  defineTool({
    name: 'profile_update',
    toolset: 'profile',
    title: 'Update application profile',
    description: 'Merges the given fields into the profile; everything else stays unchanged. Eligibility fields hold the user\'s own statements to employers. Demographic answers can only be edited on the website.',
    effect: 'write',
    destructive: true,
    input: {
      changes: profileChanges,
      onlyFillBlank: z.boolean().default(false).describe('Keeps every value that is already filled in, so that imported details only fill blanks.'),
    },
    run: async (args, context) => {
      const user = await readProfile(context)
      const { profile, changed, kept } = mergeProfile(record(user.autofill_profile), args.changes, args.onlyFillBlank)
      if (changed.length === 0) return { changed, kept, note: 'Nothing needed to change.' }
      try {
        await context.api.update('users', {
          id: `eq.${user.id}`, select: 'id', updated_at: user.updated_at ? `eq.${user.updated_at}` : 'is.null',
        }, { autofill_profile: profile, updated_at: new Date().toISOString() }, 'The profile')
      } catch (error) {
        if (error instanceof ApplyOSError && error.code === 'NOT_FOUND') {
          throw new ApplyOSError('CONFLICT', 'The profile changed while it was being updated. Read it again with profile_get and retry.')
        }
        throw error
      }
      return { changed, kept }
    },
  }),
  defineTool({
    name: 'profile_import',
    toolset: 'profile',
    title: 'Read profile details from a resume',
    description: 'Extracts profile fields from a saved document, resume text or a file. Nothing is saved; profile_update saves profile fields.',
    effect: 'draft',
    usesAI: true,
    input: {
      documentId: id('Document').optional(),
      text: z.string().trim().min(40).max(200_000).optional(),
      file: documentFile.optional(),
    },
    run: async (args, { api, files, signal }) => {
      requireOne({ documentId: args.documentId, text: args.text, file: args.file })
      const options = { method: 'POST', signal, timeoutMs: AI_TIMEOUT_MS } as const
      const path = '/api/extension/profile/import'
      if (!args.file) return api.app(path, { ...options, json: { documentId: args.documentId, text: args.text } })
      const file = await files.load(args.file, DOCUMENT_TYPES, 25 * 1024 * 1024)
      return api.app(path, {
        ...options,
        form: () => {
          const data = new FormData()
          data.append('file', new File([new Uint8Array(file.bytes)], file.name, { type: file.mimeType }))
          return data
        },
      })
    },
  }),
  defineTool({
    name: 'profile_fill_sources',
    toolset: 'profile',
    title: 'List documents that can fill the profile',
    description: 'Lists analyzed documents whose saved details can fill blank profile fields with profile_fill_from_documents.',
    effect: 'read',
    input: {},
    run: (_args, { api, signal }) => api.app('/api/profile/autofill-from-documents', { signal }),
  }),
  defineTool({
    name: 'profile_fill_from_documents',
    toolset: 'profile',
    title: 'Fill blank profile fields from documents',
    description: 'Copies details from analyzed documents into blank profile fields and saves the profile. Values that are already filled in are kept. Earlier documents in the list win. Does not run AI.',
    effect: 'write',
    input: { documentIds: z.array(z.uuid()).min(1).max(100) },
    run: async (args, { api }) => {
      const result = await api.app('/api/profile/autofill-from-documents', { method: 'POST', json: { documentIds: [...new Set(args.documentIds)] } })
      return { filledCount: result.filledCount, documentsUsed: result.documentsUsed, profile: withoutDemographics(result.profile) }
    },
  }),
]

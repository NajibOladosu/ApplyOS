import type { Row } from '../api.ts'
import { ApplyOSError } from '../errors.ts'
import { inList, type ToolContext } from '../tool.ts'

/** Everything about a document except its text, storage address and owner. */
export const DOCUMENT_COLUMNS = 'id,file_name,file_type,file_size,analysis_status,analysis_error,parsed_at,report_generated_at,summary_generated_at,created_at'
export const APPLICATION_COLUMNS = 'id,title,company,url,status,priority,type,deadline,archived,created_at,updated_at'

export function requireOne(values: Record<string, unknown>): void {
  if (Object.values(values).filter((value) => value !== undefined).length !== 1) {
    throw new ApplyOSError('INVALID_INPUT', `Provide exactly one of: ${Object.keys(values).join(', ')}.`)
  }
}

/**
 * Row level security lets a user link any document ID to their own application,
 * so ownership is checked before linking.
 */
export async function linkDocuments({ api }: ToolContext, applicationId: string, documentIds: string[]): Promise<void> {
  await requireDocuments(api, documentIds)
  await api.insert(
    'application_documents',
    documentIds.map((documentId) => ({ application_id: applicationId, document_id: documentId })),
    { onConflict: 'application_id,document_id' },
  )
}

export async function requireDocuments(api: ToolContext['api'], documentIds: string[]): Promise<void> {
  const unique = [...new Set(documentIds)]
  const { id: userId } = await api.user()
  const found = await api.select('documents', { select: 'id', id: inList(unique), user_id: `eq.${userId}` })
  if (found.length !== unique.length) throw new ApplyOSError('NOT_FOUND', 'One or more documents were not found in this account.')
}

/** Stops an agent that retries after a timeout from creating the same application twice. */
export async function refuseDuplicateUrl({ api }: ToolContext, url: string | undefined, allowDuplicate: boolean): Promise<void> {
  if (!url || allowDuplicate) return
  const [existing] = await api.select('applications', { select: 'id,title', url: `eq.${url}`, limit: '1' })
  if (existing) {
    throw new ApplyOSError('CONFLICT', `An application with this URL already exists: ${String(existing.id)}. Use it, or set allowDuplicate to true.`)
  }
}

export async function requireApplication({ api, signal }: ToolContext, id: string, columns = 'id'): Promise<Row> {
  return api.selectOne('applications', { select: columns, id: `eq.${id}` }, 'The application', signal)
}

/** Removes undefined entries so that they are not sent as changes. */
export function definedOnly(changes: Row): Row {
  const entries = Object.entries(changes).filter(([, value]) => value !== undefined)
  if (entries.length === 0) throw new ApplyOSError('INVALID_INPUT', 'Provide at least one field to change.')
  return Object.fromEntries(entries)
}

export function safeMessage(error: unknown): string {
  return error instanceof ApplyOSError ? error.message : 'Unexpected error.'
}

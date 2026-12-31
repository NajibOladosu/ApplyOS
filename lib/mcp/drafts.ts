import 'server-only'
import { ApiClient, type SessionSource } from '@/mcp/src/api'
import { ApplyOSError } from '@/mcp/src/errors'
import type { DraftStore, ResumeDraft } from '@/mcp/src/resume'

/**
 * Keeps unsaved resumes between requests, because this server has no memory of
 * its own. It uses the user's session, so row level security applies.
 */
export class SavedDrafts implements DraftStore {
  private readonly api: ApiClient

  constructor(sessions: SessionSource) {
    this.api = new ApiClient(sessions)
  }

  async add(_userId: string, draft: ResumeDraft): Promise<string> {
    const [row] = await this.api.insert<{ id: string }>('mcp_resume_drafts', { draft: { ...draft } })
    if (!row) throw new ApplyOSError('SERVER_ERROR', 'The draft could not be kept. Pass the resume content directly instead.')
    return row.id
  }

  async get(userId: string, id: string): Promise<ResumeDraft> {
    const [row] = await this.api.select<{ draft: ResumeDraft }>('mcp_resume_drafts', {
      select: 'draft', id: `eq.${id}`, user_id: `eq.${userId}`, limit: '1',
    })
    if (!row) throw new ApplyOSError('NOT_FOUND', 'That draft is no longer available. Drafts are kept for 24 hours, up to 20 at a time. Create it again.')
    return row.draft
  }
}

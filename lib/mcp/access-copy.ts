import type { AccessLevel } from './scopes'

/** One description of each access level, used wherever people grant or review it. */
export const ACCESS_COPY: Record<AccessLevel, { label: string; text: string }> = {
  read: {
    label: 'Read only',
    text: 'See your applications, documents, profile and interview history.',
  },
  draft: {
    label: 'Read and draft',
    text: 'Also create drafts and exports, some with ApplyOS AI. Your saved records stay as they are.',
  },
  full: {
    label: 'Read, draft and edit',
    text: 'Also add, change and delete your applications, documents, answers and interviews.',
  },
}

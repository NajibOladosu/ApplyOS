import type { Tool } from '../tool.ts'
import { accountTools } from './account.ts'
import { applicationTools } from './applications.ts'
import { documentTools } from './documents.ts'
import { interviewTools } from './interviews.ts'
import { profileTools } from './profile.ts'
import { questionTools } from './questions.ts'
import { resumeTools } from './resumes.ts'

export const allTools: Tool[] = [
  ...accountTools, ...applicationTools, ...documentTools, ...resumeTools, ...questionTools, ...profileTools, ...interviewTools,
]

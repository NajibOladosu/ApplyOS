import type { Tool } from '../tool.js'
import { accountTools } from './account.js'
import { applicationTools } from './applications.js'
import { documentTools } from './documents.js'
import { interviewTools } from './interviews.js'
import { profileTools } from './profile.js'
import { questionTools } from './questions.js'
import { resumeTools } from './resumes.js'

export const allTools: Tool[] = [
  ...accountTools, ...applicationTools, ...documentTools, ...resumeTools, ...questionTools, ...profileTools, ...interviewTools,
]

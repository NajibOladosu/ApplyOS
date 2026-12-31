# Coverage

What ApplyOS does with AI, and how this MCP server covers it. `npm test` fails when an API route or a tool is missing from this page.

**AI** means that the tool uses the AI source chosen in ApplyOS Settings. **Agent-native** means that your coding agent can do the same work itself: it reads the context with the listed read tools and saves its own result.

The hosted server never opens web pages. It leaves out `job_parse` and `questions_extract_from_url`, and its `apply_kit_run` works from pasted text. There, use the agent-native path.

## AI features

| Feature | App route | AI tool | Agent-native path |
| --- | --- | --- | --- |
| Read a job posting | `/api/apply-kit/parse` | `job_parse` | Read the text, then `applications_create` |
| Summarize a job | `/api/ai/summarize-jd` | `job_summarize` | `application_context` |
| Apply Kit (whole flow) | Runs in the browser over several routes | `apply_kit_run` | The `apply_to_job` prompt |
| Job Fit for a resume version | `/api/applications/analyze` | `job_fit_analyze` | `application_context`, `resume_load`, `job_fit_save` |
| Quick compatibility check | `/api/ai/compatibility` | `job_fit_quick_check` | Same reads, no saving needed |
| Cover letter | `/api/cover-letter/generate` | `cover_letter_generate` | Write it, then `applications_update` with `manualCoverLetter` |
| Upload and analyze documents | `/api/documents/upload` | `documents_upload` | Not applicable: the route always runs AI |
| Analyze again | `/api/documents/reprocess` | `documents_analyze` | `documents_get`, `documents_save_analysis` |
| Document report | `/api/documents/[id]/report` | `documents_report` | `documents_get`, `documents_save_analysis` |
| Document summary | `/api/documents/[id]/summary` | `documents_summarize` | `documents_get`, `documents_save_analysis` |
| Structure resume text | `/api/editor/parse-text` | `resume_parse_text` | `resume_load`, then pass your own `blocks` |
| Rewrite a resume block | `/api/editor/ai-rewrite` | `resume_rewrite_block` | Edit `blocks`, `resume_save_version` |
| Tailor a resume | `/api/editor/apply-recommendations` | `resume_tailor` | Edit `blocks`, `resume_save_version` |
| Find questions on a page | `/api/questions/extract-from-url` | `questions_extract_from_url` | `questions_add` |
| Answer saved questions | `/api/questions/regenerate` | `questions_generate_answers` (one question) | `questions_list`, `questions_update` |
| Answer all questions, streamed | `/api/questions/regenerate/stream` | `questions_generate_answers` (all) | `questions_list`, `questions_update` |
| Draft an answer (extension) | `/api/extension/answer` | `question_answer_draft` | `profile_get`, `documents_get` |
| Read a profile from a resume (extension) | `/api/extension/profile/import` | `profile_import` | `documents_get`, `profile_update` |
| Interview questions | `/api/interview/generate-questions` | `interview_generate_questions` | `interview_create_session` |
| Company interview | `/api/interview/company-prep` | `interview_company_prep`, `interview_templates_list` | `interview_create_session` |
| Resume interview | `/api/interview/grill-resume` | `interview_grill_resume` | `interview_create_session` |
| Conversational interview | `/api/interview/conversation` | `interview_converse` | Ask in chat, `interview_save_turns`, `interview_complete` |
| Realtime voice interview | `/api/interview/live-session/init` | `interview_live_link` (handoff: you hold it in the browser), then `interview_report` | Ask in chat, or `audio_transcribe` for recorded answers |
| Score an answer | `/api/interview/submit-answer` | `interview_submit_answer` | `interview_save_evaluation` |
| Interview report | `/api/interview/report/generate` | `interview_report` | `interview_session_get`, `interview_save_evaluation` |
| Transcribe audio | `/api/interview/voice/transcribe` | `audio_transcribe` | Not applicable |
| AI sources | `/api/ai/connections` | `ai_sources_get`, `applyos_status` (reading only) | |
| Choose the AI source | `/api/ai/connections/select` | `ai_source_select` | |
| Test a connection | `/api/ai/connections/test` | `ai_connection_test` | |

## Supporting features without AI

| Feature | App route or table | Tool |
| --- | --- | --- |
| Find and read applications | `applications` | `applications_list`, `application_context` |
| Create, change and link applications | `applications`, `application_documents` | `applications_create`, `applications_update`, `applications_link_documents` |
| Find and read documents | `/api/documents/[id]` | `documents_list`, `documents_get` (reads the table, without the storage address) |
| Applications of a document | `/api/documents/[id]/applications` | `application_context` shows the link from the other side |
| Resume versions | `resume_versions` | `resume_versions_list`, `resume_load`, `resume_save_version` |
| Convert a DOCX | `/api/editor/import-docx` | `resume_load` |
| Detect the layout | `/api/editor/detect-layout` | `resume_detect_layout` |
| Export | `/api/editor/export-pdf` and `/api/editor/export-docx` | `resume_export` |
| Questions | `questions` | `questions_list`, `questions_add`, `questions_update`, `questions_delete` |
| Profile | `users.autofill_profile` | `profile_get`, `profile_update` |
| Fill the profile from documents | `/api/profile/autofill-from-documents` | `profile_fill_sources`, `profile_fill_from_documents` |
| Interview history | `interview_sessions` and related tables | `interview_sessions_list`, `interview_session_get` |
| Save interview turns | `/api/interview/live-session/flush` | `interview_save_turns` |
| Finish an interview | `/api/interview/live-session/complete` | `interview_complete` |
| Reset an interview | `/api/interview/reset` | `interview_reset` |
| Sign-in settings | `/api/mcp/config` | Used by `applyos-mcp login` |
| The hosted server itself | `/api/mcp` | Serves these tools at `https://www.applyos.io/api/mcp`, except for those that open web pages and arguments that name local files |
| Sign-in for the hosted server | `/api/oauth/register`, `/api/oauth/token`, `/api/oauth/revoke` | Used by the client |

## Not covered, and why

| Feature | Route | Reason |
| --- | --- | --- |
| Voice audio inside the MCP client | `/api/interview/live-session/init` | It needs a live microphone and a WebSocket to Gemini or OpenAI, which MCP over stdio cannot carry. The route returns a provider token, which must not reach a model, so no tool calls it. `interview_live_link` hands the session over to the website instead, and the result is read back with `interview_session_get` or `interview_report`. |
| Save a realtime voice evaluation | `/api/interview/save-answer-v2` | The website calls it during a live voice interview. It always records the answer as spoken. `interview_save_evaluation` saves the same data as text. |
| Connect or remove an AI provider | `/api/ai/connections` (POST, DELETE) | Provider API keys must not pass through a model. Use ApplyOS Settings. |
| Delete applications, documents or resume versions | Tables | Too much is lost at once. Use the website. |
| Connected apps | `/api/mcp/connections` | People review and disconnect apps in Settings. An app must not be able to change that. |
| Account changes | `/api/account/avatar`, `/api/account/delete`, `/api/auth/resend-verification`, `/api/auth/verify-email` | Not AI work, and account deletion is irreversible. |
| Emails | `/api/email/test`, `/api/email/unsubscribe`, `/api/email/welcome`, `/api/notifications/send-status-email` | Tools never send messages. |
| CSV import | `/api/applications/import/execute`, `/api/applications/import/template`, `/api/applications/import/validate` | No AI. An agent can read a CSV itself and call `applications_create`. |
| Analytics, notes and feedback | `/api/analytics/metrics`, `/api/analytics/status-flow`, `/api/notes`, `/api/notes/[id]`, `/api/feedback` | No AI. |
| Scheduled jobs | `/api/cron/cleanup-old-notifications`, `/api/cron/deadline-reminders`, `/api/cron/retry-ai-tasks`, `/api/cron/weekly-digest` | Internal and protected by a server secret. |

## AI outside the API routes

| Code | Status |
| --- | --- |
| Realtime voice client in `lib/gemini-live` | Runs in the browser. `interview_live_link` leads the user to it, see [README.md](README.md#live-voice-interviews). |
| Field matching in the browser extension | Not AI: it uses fixed rules. Its two AI calls are covered by `question_answer_draft` and `profile_import`. |
| Retry queue for rate-limited AI tasks | Internal. It finishes a failed upload analysis later; `documents_analyze` does it at once. |
| Blog generator and screenshot analysis | Internal marketing tools, not user features |
| `createAudioDialogSession` in `shared/infrastructure/ai-audio.ts` | Not used by the app |

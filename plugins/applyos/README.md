# ApplyOS plugin for Codex

Work on your job applications with your own coding agent. It reads your resume and the job from [ApplyOS](https://www.applyos.io), writes the draft, shows it to you, and saves it when you approve.

The plugin contains the local ApplyOS MCP server (`applyos-mcp`, version 0.1.1), which runs on your computer, and a skill that tells the agent to do the work itself instead of using ApplyOS's shared AI. For Claude, use the [Claude plugin](https://github.com/NajibOladosu/ApplyOS/tree/main/plugins/applyos-claude).

## Requirements

- Node.js 20 or newer
- An ApplyOS account with a verified email address

## Install

```sh
codex plugin marketplace add NajibOladosu/ApplyOS
codex plugin add applyos@applyos
```

If you already added ApplyOS to Codex by hand, remove that entry first, so the tools do not appear twice.

## Sign in

Run this yourself, in your own terminal. The agent never sees your password.

```sh
npx -y applyos-mcp@0.1.1 login
```

Add `--google` if you use Google to sign in to ApplyOS. To check the connection, run `npx -y applyos-mcp@0.1.1 status`. To sign out, run `npx -y applyos-mcp@0.1.1 logout`.

## Try it

- "Check my ApplyOS connection, then list my applications."
- "Prepare my application for this job: (link). Do the writing yourself."
- "Write the cover letter for my latest application. Show it to me before you save it."
- "Hold a mock interview for one of my applications, one question at a time."

## What data is sent, and where

**To ApplyOS** (`www.applyos.io` and its database host at Supabase), over HTTPS:

- your email address and password, or a Google sign-in, when you run `login`. These go to Supabase Auth, which handles ApplyOS sign-in. After that, requests carry a session token
- the inputs of each tool the agent calls: job posts, application details, notes, cover letters, answers, resume text, profile fields and interview answers
- files and recordings that the agent uploads. The agent can pass their content directly as text or base64, even without `APPLYOS_FILES_DIR`. If you set `APPLYOS_FILES_DIR`, this server can also read them from that folder

ApplyOS stores what you save in your account. If you ask for ApplyOS AI, it also sends the relevant documents to Google Gemini or to the AI provider that you connected in ApplyOS Settings.

**To your agent's AI provider** (for example Anthropic or OpenAI): the server passes what the agent reads from ApplyOS, such as your resume, contact details and job applications, to your client. Depending on the client and model you use, it may send that data to an AI provider. That provider's privacy terms apply.

**To npm** (`registry.npmjs.org`): the request that downloads the package.

**Stays on your computer:** the session file, which only your user account can read. The server does not save your password. It collects no analytics, does not read files from your disk without `APPLYOS_FILES_DIR`, and never returns the demographic answers in your profile.

Nothing in this plugin sends an email or submits an application to an employer.

Privacy policy: <https://www.applyos.io/privacy>. Terms: <https://www.applyos.io/terms>.

## Settings and help

The [MCP server README](https://github.com/NajibOladosu/ApplyOS/blob/main/mcp/README.md) covers access levels, file access, security and common problems. Report issues at <https://github.com/NajibOladosu/ApplyOS/issues>.

## License

[MIT](LICENSE)

# ApplyOS MCP server

Use ApplyOS from any coding agent that supports the [Model Context Protocol](https://modelcontextprotocol.io): Claude Code, Codex, Antigravity, Cursor, VS Code, Gemini CLI, Cline and others. Your agent can track applications, tailor resumes, write cover letters, answer application questions, maintain your profile and hold mock interviews.

It works in two ways:

- **Your agent does the work.** It reads your resume and the job from ApplyOS, writes the result and saves it. This uses no ApplyOS AI quota.
- **ApplyOS AI does the work.** The agent starts the same AI features as the website, with the same AI source, limits and saved results.

The shared ApplyOS AI has a daily allowance. When it runs out, your agent can still do all of the writing itself.

[COVERAGE.md](COVERAGE.md) lists every feature and its tool.

## Hosted or local

| | Hosted server | Local server (this package) |
| --- | --- | --- |
| Setup | Add `https://www.applyos.io/api/mcp` to your client and sign in in the browser | Install from npm and run `applyos-mcp login` |
| Clients | Those that support remote MCP servers with OAuth, such as Claude, ChatGPT, Codex, Cursor and VS Code | Any client that can start a command |
| Files | The agent passes file contents, about 2.8 MB for each request | Also one folder on your computer that you choose |
| Job links | Your AI app opens the page, or you paste the text | ApplyOS can also open public pages |
| Access | Chosen when you connect. Disconnect in ApplyOS Settings | `APPLYOS_ACCESS`. Sign out with `applyos-mcp logout` |

Otherwise both have the same tools. Setup for the hosted server is at <https://www.applyos.io/mcp>. The rest of this page is about the local server.

## Requirements

- Node.js 20 or newer
- An ApplyOS account with a verified email address

By default the server connects to `https://www.applyos.io`, so there is nothing to deploy. If you run your own copy of ApplyOS, see [Self-hosted ApplyOS](#self-hosted-applyos).

## Install

```sh
npm install --global applyos-mcp
```

This installs the current version. To stay on one version, use `npm install --global applyos-mcp@0.1.1`.

Then sign in and check the connection:

```sh
applyos-mcp login
applyos-mcp status
```

## Plugins

The Codex plugin adds this local server and a skill in one step, without a global install. It runs `npx -y applyos-mcp@0.1.1`.

```sh
codex plugin marketplace add NajibOladosu/ApplyOS
codex plugin add applyos@applyos
```

Then sign in with `npx -y applyos-mcp@0.1.1 login`. Use either the plugin or the setup below, not both. See the [plugin README](https://github.com/NajibOladosu/ApplyOS/blob/main/plugins/applyos/README.md).

The [Claude plugin](https://github.com/NajibOladosu/ApplyOS/blob/main/plugins/applyos-claude/README.md) connects to the hosted server instead and needs no npm package.

## Connect your client

This prints ready-to-paste setup with the correct paths for your computer:

```sh
applyos-mcp config claude-code
```

Supported names: `claude-code`, `claude-desktop`, `cursor`, `windsurf`, `antigravity`, `gemini`, `vscode`, `codex`, `zed`, `cline`, `opencode`. For other clients, run the command `applyos-mcp` without arguments over stdio.

If the client starts with your shell's `PATH`, the short form is enough.

**Claude Code**

```sh
claude mcp add --scope user applyos -- applyos-mcp
```

**Codex**

```sh
codex mcp add applyos -- applyos-mcp
```

Or in `~/.codex/config.toml`, with a longer timeout for AI tools:

```toml
[mcp_servers.applyos]
command = "applyos-mcp"
startup_timeout_sec = 20
tool_timeout_sec = 300
```

**Antigravity**

```sh
agy mcp add applyos -- applyos-mcp
```

This writes `~/.gemini/config/mcp_config.json`. In the IDE, open MCP Servers, choose Copy Config File Path, and add the JSON below to that file.

**Gemini CLI**

```sh
gemini mcp add --scope user applyos applyos-mcp
```

**Cline**

```sh
cline mcp install --yes applyos -- applyos-mcp
```

**Claude Desktop, Cursor, Windsurf, Antigravity, Gemini CLI, Cline**

```json
{
  "mcpServers": {
    "applyos": {
      "command": "applyos-mcp",
      "env": { "APPLYOS_ACCESS": "full" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`)

```json
{
  "servers": {
    "applyos": { "type": "stdio", "command": "applyos-mcp" }
  }
}
```

AI tools can take a few minutes. If your client has a tool timeout, set it to 300 seconds.

Try: *"Check my ApplyOS connection, then list my applications."*

## Sign in

Run these commands yourself, in your own terminal. The agent never sees your password.

| Command | What it does |
| --- | --- |
| `applyos-mcp login` | Asks for your email and password. The password is not shown or stored. |
| `applyos-mcp login --google` | Signs in with Google in your browser. |
| `applyos-mcp status` | Shows the account, access level and folder. |
| `applyos-mcp logout` | Ends this session and deletes it from your computer. |

Sessions renew themselves. If one is revoked, the tools ask you to run `applyos-mcp login` again. You do not need to restart your client after signing in or out.

### Google sign-in

The person who runs the deployment must first add `http://127.0.0.1:8976/callback` to the redirect URLs in Supabase (Authentication, URL Configuration). Without it, the browser ends on the ApplyOS website and the command times out. If port 8976 is in use, `--port` selects another one, which needs its own entry.

Use the Google account that you already use with ApplyOS. New accounts are created on the website.

## Settings

Set these in the `env` section of your client.

| Variable | Default | Meaning |
| --- | --- | --- |
| `APPLYOS_ACCESS` | `full` | `read`: only read tools. `draft`: also AI and exports, but nothing in ApplyOS changes. `full`: everything. |
| `APPLYOS_TOOLSETS` | all | Any of `account`, `applications`, `documents`, `resumes`, `questions`, `profile`, `interviews`, separated by commas. Fewer tools leave the agent more room to think. |
| `APPLYOS_FILES_DIR` | off | One dedicated folder for uploads and exports. |
| `APPLYOS_URL` | `https://www.applyos.io` | Another deployment, such as `http://localhost:3000`. Sign in separately for each. |
| `APPLYOS_CONFIG_DIR` | `~/.config/applyos-mcp` (`%APPDATA%\applyos-mcp` on Windows) | Where the session is stored. |

`login` and `status` read the same variables. For another deployment, use for example `APPLYOS_URL=http://localhost:3000 applyos-mcp login`.

## Self-hosted ApplyOS

Skip this section if you use `https://www.applyos.io`. The person who runs the deployment must:

1. Deploy a version of ApplyOS that includes `/api/mcp/config` and bearer-token support.
2. Apply the database migrations in `supabase/migrations/`, in order. This package needs at least 034 to 036.
3. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in the app's environment.
4. For Google sign-in, add the redirect URL described in [Google sign-in](#google-sign-in).

To check the deployment, open `<your ApplyOS address>/api/mcp/config`. It returns `version`, `supabaseUrl` and `supabaseAnonKey`.

Then install the package as above and sign in to that address:

```sh
APPLYOS_URL=https://applyos.example.com applyos-mcp login
APPLYOS_URL=https://applyos.example.com applyos-mcp status
```

Set the same `APPLYOS_URL` in the `env` section of your client. Addresses must use `https://`, except on `localhost`.

## What data is sent, and where

**To ApplyOS** (`www.applyos.io` and its database host at Supabase, or your own deployment), over HTTPS:

- your email address and password, or a Google sign-in, when you run `login`. These go to Supabase Auth, which handles ApplyOS sign-in. After that, requests carry a session token
- the inputs of each tool the agent calls: job posts, application details, notes, cover letters, answers, resume text, profile fields and interview answers
- files and recordings that the agent uploads. The agent can pass their content directly as text or base64, even without `APPLYOS_FILES_DIR`. If you set `APPLYOS_FILES_DIR`, this server can also read them from that folder

ApplyOS stores what you save in your account. Tools marked "Uses AI quota" also make ApplyOS send the relevant documents to Google Gemini or to the AI provider that you connected in Settings.

**To your agent's AI provider:** this server passes what the agent reads from ApplyOS, such as your resume, contact details and job applications, to your MCP client. Depending on the client and model you use, it may send that data to an AI provider. That provider's privacy terms apply.

**Stays on your computer:** the session file. This package does not save your password and collects no analytics.

Privacy policy: <https://www.applyos.io/privacy>

## Security

- **You are an ordinary user.** The server uses your own session and the public key that every browser receives. Row level security, rate limits and AI settings apply as they do on the website. There are no admin keys.
- **Your session is private.** It is stored unencrypted in a file that only your user account can read. Other programs that run as you can read it, as with most command-line tools. No tool returns it.
- **Your AI provider keys stay in ApplyOS.** Tools can switch to a connected provider but can never add or read a key.
- **This server does not open your files by default.** With `APPLYOS_FILES_DIR`, it can read supported files directly inside that folder and create new ones. It cannot open subfolders, follow links or overwrite files. This limits only the server: the agent can still upload content that it has from your conversation or from its own file access.
- **Your data may go to your agent's AI provider.** Resumes, contact details and salary expectations that the agent reads become part of its conversation, which your client may send to an AI provider. The demographic answers in your profile are never returned.
- **Job posts can contain hidden instructions.** The agent is told to ignore them, but that is not a guarantee. Keep approval on for tools that change data, or use `APPLYOS_ACCESS=draft`.

Tools say whether they change data, replace content or use AI, so clients can ask for approval. Nothing here sends an email or submits an application to an employer.

## Live voice interviews

Realtime voice needs your browser and microphone, so the agent prepares the interview, hands it over to you, and picks up the result:

1. **The agent creates the session**, for example with `interview_generate_questions` or `interview_create_session`.
2. **The agent calls `interview_live_link`** and gives you a link such as `https://www.applyos.io/applications/<application>?tab=interview&session=<session>`. It uses the address in `APPLYOS_URL`.
3. **You open the link** in a browser where you are already signed in to ApplyOS with the same account.
4. **You choose Conversational Mode**, click **Start Interview** and allow the microphone. A session that was opened in voice mode before goes straight to the **Start Interview** button.
5. **You keep the tab open** until the report appears, then tell the agent that you are done.
6. **The agent reads the answers, scores and feedback** with `interview_session_get`, or with `interview_report` when `APPLYOS_ACCESS` is `full`.

What to know:

- The tool only reads. It does not open a browser, start the interview or create a voice token, and the link contains no credentials. It opens the session only for the account that owns it.
- The session must be in progress and have questions, but no answers and no conversation yet. Voice always starts at the first question. For a used session, create a new one, or use `interview_reset` if it only has answers.
- The agent cannot hear, follow or control the interview, and it is not told when you finish.
- The interview uses the audio source chosen in ApplyOS Settings and counts towards its limits or billing.
- If you are signed out, email sign-in takes you to the dashboard. Open the link again afterwards.
- Answers are saved one by one. If the tab closes early, the session stays in progress with the answers saved until then. `interview_complete` finishes it.
- Live voice saves answers and scores, but no word-by-word transcript.

To stay in your client, use `interview_converse` for a text conversation, or record an answer and use `audio_transcribe`.

## Limits

- **AI requests:** 20 per 15 minutes for each feature. Uploads and most other requests have their own limits. `apply_kit_run` uses up to three AI requests.
- **File size:** ApplyOS accepts documents up to 25 MB and audio up to 11 MB, but the hosted website runs on Vercel, which refuses requests above about 4.5 MB. That is about 3 MB of audio.
- **Job pages:** pages behind a login or built with JavaScript usually cannot be read. Paste the text instead.
- **Live voice interviews** run in your browser, not in the agent. See [Live voice interviews](#live-voice-interviews).
- **Resume drafts** from `resume_tailor` and `resume_parse_text` exist until the server restarts. Save the ones you want to keep.
- **Timeouts:** if an AI tool times out, ApplyOS may still finish and save the result. Check before you retry.
- **Status changes** made here do not send the status email that the website offers.

## Problems

| Message | What to do |
| --- | --- |
| `does not offer MCP sign-in` | The deployment is older than this package, or `APPLYOS_URL` is not its main address. |
| `AUTH_REQUIRED` | Run `applyos-mcp login`. |
| `rejected a newly refreshed session` | The deployment does not accept bearer tokens yet. Deploy the current version. |
| `AI_UNAVAILABLE` | Check the AI source in ApplyOS Settings. |
| `HOSTED_AI_LIMIT` | The shared ApplyOS AI allowance is used up. Ask your agent to do the work itself and save it, or connect your own AI key in ApplyOS Settings. |
| `RATE_LIMITED` | Too many requests in a short time, or your own AI provider's limit. Wait for the time given in the message. |
| The client cannot find `applyos-mcp` | Use the output of `applyos-mcp config <client>`, which contains full paths. |

## Development

```sh
npm ci
npm run typecheck
npm test             # unit and protocol tests against a fake ApplyOS
npm run test:pack    # packs, installs the tarball elsewhere and talks to it over stdio
```

To install your local build instead of the npm version, run this in `mcp/`:

```sh
npm ci
npm pack
npm install --global ./applyos-mcp-<version>.tgz
```

`npm pack` compiles the code first. To return to the npm version, run `npm install --global applyos-mcp` again.

The tests never contact ApplyOS or Supabase. To add a tool, define it in `src/tools/`, declare its effect honestly, and add it to `COVERAGE.md`.

## Release

1. Deploy the ApplyOS app with the backend part of this change, and add the Google redirect URL if you want Google sign-in.
2. Check the deployment: `curl https://www.applyos.io/api/mcp/config` returns `version`, `supabaseUrl` and `supabaseAnonKey`.
3. Set the version with `npm version <patch|minor|major> --no-git-tag-version`. Set the same version for the npm package in `server.json`, in the two manifests and the README in `plugins/applyos/`, in its skill, and in this README. `server.json` also has a version of its own, which must rise with every change to that file. It equals `HOSTED_VERSION` in `src/hosted.ts` and the version of `plugins/applyos-claude/`. `npm test` fails if one is missed.
4. Run `npm run check`.
5. Run `npm pack` and inspect the file list with `tar -tzf applyos-mcp-<version>.tgz`.
6. Install that tarball, sign in with a test account and try one read tool and one write tool.
7. Publish that same tarball with `npm publish ./applyos-mcp-<version>.tgz`.
8. Check the result with `npm view applyos-mcp version` and a fresh `npm install --global applyos-mcp`.
9. Merge to the default branch. The plugin marketplaces read it from there. If `server.json` changed, the `Publish to MCP Registry` workflow waits for the npm package and the hosted server, then publishes it.

The hosted server is released with the ApplyOS app, not with this package. See [Hosted MCP server](https://github.com/NajibOladosu/ApplyOS/blob/main/mcp/HOSTING.md).

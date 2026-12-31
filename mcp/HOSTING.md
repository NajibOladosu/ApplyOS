# Hosted MCP server

`https://www.applyos.io/api/mcp` lets AI apps work in an ApplyOS account over Streamable HTTP. People connect by adding that address to their app, signing in to ApplyOS and choosing what the app may do.

It runs inside the ApplyOS web app and uses the tools from `mcp/src`. The npm package `applyos-mcp` serves them over stdio, together with two that only it has, and is released separately. See [What it retrieves](#what-it-retrieves).

## How it works

```
AI app ── opaque MCP token ──> /api/mcp ── user's own ApplyOS session ──> /api/* routes and Supabase REST (RLS)
                                  │
                                  └── service role ──> only the mcp_* connection tables
```

1. The app calls `/api/mcp` without a token and gets a 401 that names `/.well-known/oauth-protected-resource/api/mcp`.
2. It reads that and `/.well-known/oauth-authorization-server`, then registers at `/api/oauth/register`.
3. It opens `/oauth/authorize`. The request is checked, encrypted into a cookie for 30 minutes, and the browser goes to `/oauth/consent`. People who are signed out sign in first.
4. The consent page shows the app's name, where the answer goes, and the access levels. The answer goes to `/oauth/decision`, which returns the app's callback with a code.
5. The app exchanges the code at `/api/oauth/token` with its PKCE verifier. ApplyOS starts a separate Supabase session for this connection, encrypts it, and returns opaque tokens.
6. Every MCP request finds its connection by token, decrypts that session, and runs the tool as the user. Each request has its own server object, so nothing is shared between users.

| Part | Where |
| --- | --- |
| Endpoint | `app/api/mcp/route.ts`, `mcp/src/hosted.ts` |
| OAuth endpoints and metadata | `app/oauth/`, `app/api/oauth/`, `app/.well-known/` |
| Rules, crypto, storage, sessions, drafts | `lib/mcp/` |
| Tables and atomic operations | `supabase/migrations/038_mcp_oauth.sql` |
| Connected apps in Settings | `app/settings/connected-apps.tsx`, `app/api/mcp/connections/route.ts` |

## Security model

- **Apps never get an ApplyOS or Supabase session.** Their tokens are random strings that work only at `/api/mcp`. The database holds SHA-256 hashes.
- **User data is read with the user's session.** Row level security, rate limits and AI settings apply as on the website. The service role is used for sign-in and the connection tables, never for tools.
- **Stored sessions are encrypted** with AES-256-GCM. The key is derived from `AI_CONNECTION_ENCRYPTION_KEY` for this purpose only, and each session is tied to its connection and user.
- **Browser sessions stay separate.** Connecting, refreshing or disconnecting an app does not sign anyone out of the website.
- **Codes** last two minutes and work once, with S256 PKCE. A second use ends the connection.
- **Refresh tokens** work once. A second use ends the connection, because two parties hold the token.
- **Callbacks** are limited to `localhost`, `127.0.0.1` and `[::1]` on any port, and to fixed addresses of Claude, ChatGPT, VS Code and Cursor. See `lib/mcp/redirects.ts`. App names are chosen by the app, and the consent page says so.
- **Consent** needs a request from the same origin, the encrypted cookie, and a value tied to the request and the signed-in account.
- **Logs** contain error types and database codes, never tokens, addresses or tool content. OAuth parameters do not reach the consent or sign-in URLs.

| Scope | Level | Tools |
| --- | --- | --- |
| `applyos:read` | Read only | Tools that only read |
| `applyos:draft` | Read and draft | Also AI drafts and exports that change no record |
| `applyos:write` | Read, draft and edit | All 57 tools |

Each scope includes the ones above it. A call outside the scope returns HTTP 403 with the scope that is needed.

| Lifetime | |
| --- | --- |
| Access token | 1 hour |
| Refresh token | 30 days, renewed with each use |
| Connection | 180 days at most, 20 for each user (the least recently used one goes first) |
| Unsaved resume draft | 24 hours, 20 for each user |
| Unused app registration | 30 days |

## What it retrieves

Section 3.F of the [Claude directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) requires developers to own or control the endpoints their software connects to and the external resources it retrieves or renders. So no hosted tool makes ApplyOS open a page that the user or the model names:

- `job_parse` and `questions_extract_from_url` are not listed, and calling them fails as for any unknown tool. The npm package and the website keep them.
- `apply_kit_run` takes the text of the posting and refuses an address.
- `applications_create` and `applications_update` save the address of a posting as text. Nothing opens it.
- Document tools read files only from ApplyOS's own Supabase storage, and the PDF export blocks every network request.

The AI app can still open a posting with its own tools, or the user can paste it.

Two tests in `mcp/test/` guard this. `hosted.test.ts` fails when another hosted tool has a URL argument, and `coverage.test.ts` fails when another API route uses `fetchPublicUrl`. A tool that takes an address as plain text, or a route that fetches in another way, needs a manual check.

Tools marked "Uses AI quota" send content to the API of Google Gemini, OpenAI or Anthropic, depending on the user's AI source. ApplyOS holds or is given the key, but does not own those services. Describe this in the submission instead of leaving it out.

## Configuration

No new variables. Check that these are set for Production:

| Variable | Needed for |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | The server's identity. Must be `https://www.applyos.io` (`https://applyos.io` is treated as the same) |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Requests as the user |
| `SUPABASE_SERVICE_ROLE_KEY` | Connection tables and starting sessions |
| `AI_CONNECTION_ENCRYPTION_KEY` | Encryption. Changing it disconnects every app |
| `UPSTASH_KV_REST_API_URL`, `UPSTASH_KV_REST_API_TOKEN` | Recommended. Without them, rate limits count per server instance |

Preview deployments use their branch address as identity, so their tokens do not work in production. They call themselves over HTTPS, so Vercel Deployment Protection must allow that for a full test.

## Rollout

Each step can be stopped or undone before the next one.

1. **Apply the migration.** Run `038_mcp_oauth.sql` in the Supabase SQL editor of a test project first, then in production. It only adds objects, so the running app is not affected. Check that this returns `false, false, true`:

   ```sql
   select has_table_privilege('authenticated', 'public.mcp_grants', 'select'),
          has_function_privilege('authenticated', 'public.mcp_authenticate(text,text)', 'execute'),
          has_function_privilege('service_role', 'public.mcp_authenticate(text,text)', 'execute');
   ```

2. **Check the variables** above in Vercel, and in Supabase that "single session per user" is off (Authentication, Sessions). With it on, connecting an app would sign the user out of the website.
3. **Merge and deploy.** The registry workflow starts with the merge and waits up to ten minutes for the server to answer. If the migration or a variable is missing, connections fail and the rest of the app is unaffected.
4. **Check the live server:**

   ```sh
   curl -s https://www.applyos.io/.well-known/oauth-protected-resource/api/mcp
   curl -s https://www.applyos.io/.well-known/oauth-authorization-server
   curl -si -X POST https://www.applyos.io/api/mcp | head -20   # 401 with WWW-Authenticate
   ```

5. **Connect a test account** from claude.ai and from Claude Code. List applications, save and delete a test record, export a PDF, connect once with Read only and confirm that saving is refused, then disconnect in Settings and confirm that the next call asks to connect again.
6. **Check the registry entry** for `io.github.NajibOladosu/applyos`: version 0.2.0 with one remote and the npm package 0.1.1.
7. **Submit to Claude**, as described below.

**To turn it off,** revert the deployment. To end every connection at once, run `delete from public.mcp_clients;`, which also deletes the connections and tokens.

## Submitting to the Claude directory

Give only ApplyOS contacts in this and the OpenAI submission, never a personal email address or phone number.

There are two submissions at <https://claude.ai/directory/manage>. Both need a paid Claude plan, and the plugin also needs GitHub connected with push access to this repository. Submit after step 5, because reviewers use the live server.

**MCP connector**

| Field | Value |
| --- | --- |
| Server URL | `https://www.applyos.io/api/mcp` |
| Sign-in | OAuth 2.0 with dynamic client registration |
| Documentation, privacy policy | `https://www.applyos.io/mcp`, `https://www.applyos.io/privacy` |
| Support | `support@applyos.io`, `https://github.com/NajibOladosu/ApplyOS/issues` |
| Icon | `plugins/applyos-claude/assets/applyos-mcp.png` |
| Test account | A verified account with sample applications, a resume and an interview. Create it for the review and enter its password only in the form |

**Plugin bundle**

| Field | Value |
| --- | --- |
| Repository, branch | `NajibOladosu/ApplyOS`, `main` |
| Plugin path | `plugins/applyos-claude` |

Before each submission, run `claude plugin validate plugins/applyos-claude`. For a new version, raise the version in both hosted `plugin.json` files, `server.json` and `HOSTED_VERSION` together.

Tell Anthropic about later changes to tools, descriptions or connected services, as section 3.H of the policy requires.

Reviewers reject tool descriptions that tell the model how to behave. Descriptions say what a tool does, and guidance goes into the server instructions in `mcp/src/server.ts`. `mcp/test/descriptions.test.ts` checks this.

## Submitting to the OpenAI plugin directory

ChatGPT and Codex share one directory. Submit at <https://platform.openai.com/plugins>. The rules are at <https://developers.openai.com/plugins/deploy/submission>.

1. **Prepare the account.** Complete individual or business verification for the name to publish under. The organization needs a project with global data residency, and the person submitting needs Apps Management Write.
2. **Build the ZIP** from the repository root:

   ```sh
   rm -f /tmp/applyos-openai.zip
   (cd plugins/applyos-openai && zip -X -r /tmp/applyos-openai.zip plugin.json mcp.json LICENSE README.md assets skills -x '*.DS_Store')
   ```

   To test the ZIP locally, note that Codex CLI 0.180.0 loads the skill but skips a server in `mcp.json` that has the `extensions` block, which the portal requires. Test the server in ChatGPT as a custom MCP server instead.

3. **Upload it and connect the server.** The portal shows a token that must be served as plain text, and nothing else, at `https://www.applyos.io/.well-known/openai-apps-challenge`. That address does not exist yet. It needs a deployment once the token is known, and must stay in place.
4. **Sign in with the test account** and check the tool scan.
5. **Complete the review details:** the test account, a link to a video walkthrough, and the reasons for the tool annotations. The five positive and three negative test cases come from `plugin.json`. Run them with the test account first.

The test account must work without MFA, email codes or magic links. It needs a verified email address, full access, and this sample data: an application for Product Designer at Northwind Studio with a job description, a linked and analyzed resume of an invented person, and a few more applications with different statuses and deadlines. Enter its password only in the portal.

## Limits

- Requests are limited to 4 MB, which is about 2.8 MB of file content. Larger files go through the website.
- 300 MCP requests for each user in 15 minutes. The limits of the API routes and of ApplyOS AI apply as well.
- A request can run for 300 seconds. If the app hangs up, a running tool is cancelled, but a change that was already sent may still be saved.
- The server speaks MCP 2025-11-25 and older. Clients of the 2026-07-28 version fall back to that. Moving to version 2 of the official SDK adds the new version natively.
- Apps register dynamically. Client ID Metadata Documents, which the 2026-07-28 version prefers, are not supported yet. Clients that offer both fall back to registration.
- Starting a session uses a Supabase sign-in link that is never sent. It replaces a password reset link that the same user requested but has not opened yet.
- Supabase limits sign-ins and refreshes for each IP address, and those of all connections come from the server. If `/api/oauth/token` starts to return 503, raise the token limits under Authentication, Rate Limits.

## Tests

`npm test` runs `tests/unit/mcp/`. Its database is real PostgreSQL in memory with every migration applied, and requests run with the roles that Supabase uses. The tests connect with the official MCP client and cover sign-in, scopes, expiry, replay, revocation, isolation between users, session refresh and invalid input. They never contact ApplyOS or Supabase.

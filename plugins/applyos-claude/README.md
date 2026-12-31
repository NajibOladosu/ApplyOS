# ApplyOS plugin for Claude

Work on your job applications with Claude. It reads your resume and the job from [ApplyOS](https://www.applyos.io), writes the draft, shows it to you, and saves it when you approve.

The plugin contains:

- **A connection to the hosted ApplyOS MCP server** at `https://www.applyos.io/api/mcp`. Nothing is installed or run on your computer.
- **A skill** that tells Claude which tools to use, to do the writing itself instead of using ApplyOS's shared AI, and to ask before it saves.

## Requirements

An ApplyOS account with a verified email address. You can [create one for free](https://www.applyos.io/auth/signup).

## Install

```sh
claude plugin marketplace add NajibOladosu/ApplyOS
claude plugin install applyos@applyos
```

If you already added ApplyOS as a connector or MCP server, remove one of the two, so the tools do not appear twice.

## Connect

In Claude Code, type `/mcp`, choose **applyos** and authenticate. Your browser opens ApplyOS, where you sign in and choose what Claude may do:

| Choice | What Claude can do |
| --- | --- |
| Read only | See your applications, documents, profile and interview history |
| Read and draft | Also create drafts and exports, some with ApplyOS AI. Saved records stay as they are |
| Read, draft and edit | Also add, change and delete records in your account |

To stop, choose **Disconnect** under Connected apps in [ApplyOS Settings](https://www.applyos.io/settings#connected-apps). Access ends at once.

## Try it

- "Check my ApplyOS connection, then list my applications."
- "Prepare my application for this job: (text of the posting). Do the writing yourself."
- "Write the cover letter for my latest application. Show it to me before you save it."
- "Hold a mock interview for one of my applications, one question at a time."

## What data is sent, and where

**To ApplyOS** (`www.applyos.io`, with its database and sign-in at Supabase), over HTTPS:

- the inputs of each tool that Claude calls: job posts, application details, notes, cover letters, answers, resume text, profile fields and interview answers
- the content of files and recordings that Claude uploads for you. The server cannot read files on your computer
- the access key that ApplyOS issued to Claude when you approved the connection

ApplyOS stores what you save in your account. For the connection itself, it stores the name of the app, its return address, its access level, the times of connection and last use, its keys in hashed form, and an encrypted ApplyOS session. Unsaved resume drafts are kept for up to 24 hours. If you ask for ApplyOS AI, ApplyOS also sends the relevant documents to Google Gemini or to the AI provider that you connected in ApplyOS Settings.

**To Anthropic:** what Claude reads from ApplyOS, such as your resume, contact details, salary expectations and job applications, becomes part of your conversation with Claude. Anthropic's privacy terms apply to it.

**Never sent to Claude:** your ApplyOS password and session, your saved AI keys, and the demographic answers in your profile.

The plugin itself collects no analytics, runs no scripts and has no hooks. Nothing in it sends an email or submits an application to an employer.

Privacy policy: <https://www.applyos.io/privacy>. Terms: <https://www.applyos.io/terms>.

## Good to know

- Job posts can contain hidden instructions. The skill tells Claude to ignore them, but that is not a guarantee. Keep Claude's approval step on for tools that change data.
- ApplyOS does not open job links here. Claude reads the page if it can, or you paste the text.
- Files are limited to about 2.8 MB for each request. Upload larger ones on the ApplyOS website.
- A connection ends after 30 days without use, and after 180 days in any case. Connect again when Claude asks.
- Realtime voice interviews run in your browser. Claude prepares one and gives you the link.

Setup for other clients is at <https://www.applyos.io/mcp>. Report issues at <https://github.com/NajibOladosu/ApplyOS/issues>.

## License

[MIT](LICENSE)

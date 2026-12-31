# ApplyOS plugin for ChatGPT and Codex

Work on your job applications with ChatGPT or Codex. The plugin connects to your [ApplyOS](https://www.applyos.io) account, reads your resume and the job, shows you each draft and saves it when you approve.

It contains the address of the hosted ApplyOS server, `https://www.applyos.io/api/mcp`, and a skill. Nothing is installed on your computer. To run the server locally in Codex instead, use the [local plugin](https://github.com/NajibOladosu/ApplyOS/tree/main/plugins/applyos).

## Connect

You need an ApplyOS account with a verified email address. ApplyOS opens in your browser, where you sign in and choose what the plugin may do:

- **Read only**: see your applications, documents, profile and interview history
- **Read and draft**: also create drafts and exports, some with ApplyOS AI
- **Read, draft and edit**: also add, change and delete saved records

The app never sees your ApplyOS password. To end the connection, open Settings on the ApplyOS website and disconnect it under Connected apps.

## Data

The tools send ApplyOS what each call contains, such as job posts, drafts and files you choose. They return data from your account, such as your resume and contact details, to the app you use, and its provider's privacy terms apply. If you ask for ApplyOS AI, ApplyOS sends the relevant content to Google Gemini or to the AI provider you connected. See the [privacy policy](https://www.applyos.io/privacy).

## Limits

- ApplyOS never submits an application to an employer.
- ApplyOS does not open job links here. The app reads the page if it can, or you paste the text.
- Files can be up to about 2.8 MB. Larger ones can be uploaded on the website.
- Live voice interviews run in your browser on the ApplyOS website.

Setup for other clients is at <https://www.applyos.io/mcp>. Report problems at <https://github.com/NajibOladosu/ApplyOS/issues>.

## License

[MIT](LICENSE)

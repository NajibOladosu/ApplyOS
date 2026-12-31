/** Setup shown on /mcp. Commands are checked against each client's documentation. */

export const INSTALL_COMMAND = 'npm install --global applyos-mcp'
export const LOGIN_COMMAND = 'applyos-mcp login'
export const GOOGLE_LOGIN_COMMAND = 'applyos-mcp login --google'
export const STATUS_COMMAND = 'applyos-mcp status'
export const CHECK_PROMPT = 'Check my ApplyOS connection, then list my applications.'

/** Must match the version in mcp/package.json, which the plugin manifests pin. */
export const PLUGIN_LOGIN_COMMAND = 'npx -y applyos-mcp@0.1.1 login'

export interface McpClient {
  id: string
  name: string
  /** What to do with `command`. */
  instruction: string
  command: string
  /** Opens the app and asks the person to confirm the server. */
  installLink?: string
  /** Commands that install the plugin instead of the package and the entry. */
  plugin?: string
  note?: string
}

const server = { command: 'applyos-mcp' }

/** Desktop apps often start without the shell's PATH, so this prints full paths. */
const configFor = (name: string) => `applyos-mcp config ${name}`

export const MCP_CLIENTS: McpClient[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    instruction: 'Run this in your terminal.',
    command: 'claude mcp add --scope user applyos -- applyos-mcp',
    plugin: 'claude plugin marketplace add NajibOladosu/ApplyOS\nclaude plugin install applyos@applyos',
  },
  {
    id: 'codex',
    name: 'Codex',
    instruction: 'Run this in your terminal.',
    command: 'codex mcp add applyos -- applyos-mcp',
    plugin: 'codex plugin marketplace add NajibOladosu/ApplyOS\ncodex plugin add applyos@applyos',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    instruction: 'Run this in your terminal.',
    command: 'agy mcp add applyos -- applyos-mcp',
    note: 'Without the agy command, run "applyos-mcp config antigravity". Then open MCP Servers in Antigravity, choose Copy Config File Path, and paste the result into that file.',
  },
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    instruction: 'Run this, then paste the result into the file that opens from Settings, Developer, Edit Config. Restart Claude Desktop.',
    command: configFor('claude-desktop'),
  },
  {
    id: 'cursor',
    name: 'Cursor',
    instruction: 'Open Cursor and confirm the server, or run this and paste the result into ~/.cursor/mcp.json.',
    command: configFor('cursor'),
    installLink: `cursor://anysphere.cursor-deeplink/mcp/install?name=applyos&config=${encodeURIComponent(btoa(JSON.stringify(server)))}`,
  },
  {
    id: 'vscode',
    name: 'VS Code',
    instruction: 'Open VS Code and confirm the server, or run this and paste the result into the file from "MCP: Open User Configuration".',
    command: configFor('vscode'),
    installLink: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'applyos', ...server }))}`,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    instruction: 'Run this in your terminal.',
    command: 'gemini mcp add --scope user applyos applyos-mcp',
  },
  {
    id: 'cline',
    name: 'Cline',
    instruction: 'Run this in your terminal.',
    command: 'cline mcp install --yes applyos -- applyos-mcp',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    instruction: 'Run this, then paste the result into ~/.codeium/windsurf/mcp_config.json.',
    command: configFor('windsurf'),
  },
  {
    id: 'zed',
    name: 'Zed',
    instruction: 'Run this, then add the result to your Zed settings.json.',
    command: configFor('zed'),
  },
  {
    id: 'opencode',
    name: 'opencode',
    instruction: 'Run this, then add the result to your opencode.json.',
    command: configFor('opencode'),
  },
  {
    id: 'other',
    name: 'Another client',
    instruction: 'Add a local (stdio) MCP server that runs this command without arguments.',
    command: 'applyos-mcp',
    note: 'If your client has a tool timeout, set it to 300 seconds.',
  },
]

const OWN_WORK = 'Do the reading and writing yourself. Do not use ApplyOS tools marked "Uses AI quota".'

/** Each one is complete work that spends the agent's allowance, not ApplyOS's. */
export const AGENT_PROMPTS = [
  {
    title: 'Start an application',
    prompt: `Use ApplyOS to prepare my application for this job: [paste the link]. Show me the title and company, save it with my newest resume, then tell me how well I fit and where the gaps are. ${OWN_WORK}`,
  },
  {
    title: 'Write a cover letter',
    prompt: `Use ApplyOS to read my latest application and its resume, then write the cover letter. Use only facts from my resume. Show me the draft and save it after I approve. ${OWN_WORK}`,
  },
  {
    title: 'Answer the open questions',
    prompt: `Use ApplyOS to find the unanswered questions in my latest application. Draft an answer for each from my resume without repeating a story, show me the drafts, and save the ones I approve. ${OWN_WORK}`,
  },
  {
    title: 'Tailor a resume',
    prompt: `Use ApplyOS to load my resume and the job from my latest application. Suggest edits with the reason for each, and save a new version after I approve. Never invent experience. ${OWN_WORK}`,
  },
  {
    title: 'Practise an interview',
    prompt: `Use ApplyOS to create a mock interview for my latest application with five questions you write. Ask me one at a time, score my answers honestly and save the feedback. ${OWN_WORK}`,
  },
]

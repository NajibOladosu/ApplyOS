import { fileURLToPath } from 'node:url'

/** Uses absolute paths because desktop apps usually start without the shell's PATH. */
const command = process.execPath
const args = [fileURLToPath(new URL('./cli.js', import.meta.url))]

const json = (value: unknown) => JSON.stringify(value, null, 2)
const mcpServers = () => json({ mcpServers: { applyos: { command, args } } })
const shell = (value: string) => (process.platform === 'win32' ? `"${value}"` : `'${value.replace(/'/g, `'\\''`)}'`)

const CLIENTS: Record<string, () => { where: string; text: string }> = {
  'claude-code': () => ({ where: 'Run in your terminal', text: `claude mcp add --scope user applyos -- ${[command, ...args].map(shell).join(' ')}` }),
  'claude-desktop': () => ({ where: 'Settings > Developer > Edit Config (claude_desktop_config.json)', text: mcpServers() }),
  cursor: () => ({ where: '~/.cursor/mcp.json', text: mcpServers() }),
  windsurf: () => ({ where: '~/.codeium/windsurf/mcp_config.json', text: mcpServers() }),
  antigravity: () => ({
    where: '~/.gemini/config/mcp_config.json, or MCP Servers > Copy Config File Path in the IDE',
    text: mcpServers(),
  }),
  gemini: () => ({ where: '~/.gemini/settings.json', text: mcpServers() }),
  vscode: () => ({ where: '.vscode/mcp.json, or "MCP: Open User Configuration"', text: json({ servers: { applyos: { type: 'stdio', command, args } } }) }),
  codex: () => ({
    where: '~/.codex/config.toml',
    // JSON strings are valid TOML basic strings.
    text: `[mcp_servers.applyos]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\nstartup_timeout_sec = 20\ntool_timeout_sec = 300`,
  }),
  zed: () => ({ where: 'Zed settings.json', text: json({ context_servers: { applyos: { command, args, env: {} } } }) }),
  cline: () => ({ where: 'Run in your terminal', text: `cline mcp install --yes applyos -- ${[command, ...args].map(shell).join(' ')}` }),
  opencode: () => ({ where: 'opencode.json', text: json({ mcp: { applyos: { type: 'local', command: [command, ...args], enabled: true } } }) }),
}

export const CLIENT_NAMES = Object.keys(CLIENTS)

export function clientConfig(name: string): { where: string; text: string } | null {
  return Object.hasOwn(CLIENTS, name) ? CLIENTS[name]!() : null
}

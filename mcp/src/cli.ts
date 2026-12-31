#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ApiClient } from './api.ts'
import { CLIENT_NAMES, clientConfig } from './clients.ts'
import { loadConfig } from './config.ts'
import { ApplyOSError } from './errors.ts'
import { LocalFileAccess } from './local-files.ts'
import { promptForCredentials, signInWithGoogle, signInWithPassword, signOut } from './login.ts'
import { availableTools, createServer } from './server.ts'
import { SessionManager, SessionStore } from './session.ts'
import { VERSION } from './version.ts'

const HELP = `applyos-mcp ${VERSION}

  applyos-mcp                     Start the MCP server on stdio (used by your MCP client)
  applyos-mcp login               Sign in with your ApplyOS email and password
  applyos-mcp login --google      Sign in with Google in your browser [--port 8976]
  applyos-mcp logout              Sign out and delete the saved session
  applyos-mcp status              Check the saved session and settings
  applyos-mcp config <client>     Print setup for: ${CLIENT_NAMES.join(', ')}

Environment:
  APPLYOS_ACCESS      read, draft or full (default full)
  APPLYOS_TOOLSETS    Comma-separated list (default all)
  APPLYOS_FILES_DIR   Folder for file uploads and exports (default off)
  APPLYOS_URL         ApplyOS address (default https://www.applyos.io)
  APPLYOS_CONFIG_DIR  Where the session is stored
`

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { google: { type: 'boolean' }, port: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
  })
  const [command, argument] = positionals
  if (values.version || command === 'version') return void console.log(VERSION)
  if (values.help || command === 'help') return void console.log(HELP)
  if (command === 'config') {
    const setup = clientConfig(argument ?? '')
    if (!setup) throw new ApplyOSError('INVALID_INPUT', `Choose a client: ${CLIENT_NAMES.join(', ')}.`)
    console.error(`${setup.where}:\n`)
    return void console.log(setup.text)
  }

  const config = loadConfig()
  const sessions = new SessionManager(new SessionStore(config.configDir, config.appUrl))

  switch (command) {
    case undefined:
    case 'serve': {
      const files = new LocalFileAccess(config.filesDir, config.configDir)
      await files.validate()
      const server = createServer(config, new ApiClient(sessions), files, { version: VERSION })
      await server.connect(new StdioServerTransport())
      // The client closing stdin is the normal way for a stdio server to end.
      process.stdin.on('close', () => process.exit(0))
      return
    }
    case 'login': {
      let session
      if (values.google) {
        const port = values.port === undefined ? undefined : Number(values.port)
        if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65_535)) {
          throw new ApplyOSError('INVALID_INPUT', '--port must be a number from 1024 to 65535.')
        }
        session = await signInWithGoogle(config, { ...(port ? { port } : {}), notify: (message) => console.error(message) })
      } else {
        const { email, password } = await promptForCredentials()
        session = await signInWithPassword(config, email, password)
      }
      console.error(`Signed in to ${config.appUrl} as ${session.user.email ?? 'your account'}.`)
      return
    }
    case 'logout': {
      const { wasSignedIn, revoked } = await signOut(config)
      if (!wasSignedIn) console.error('You were not signed in.')
      else if (revoked) console.error('Signed out. The saved session was deleted.')
      else console.error('The saved session was deleted, but ApplyOS could not be reached to end it there. It expires on its own; changing your password ends it at once.')
      return
    }
    case 'status': {
      const { user } = await sessions.current()
      console.log(`Signed in to ${config.appUrl} as ${user.email ?? 'your account'}`)
      console.log(`Access: ${config.access} (${availableTools(config).length} tools)`)
      console.log(`Toolsets: ${[...config.toolsets].join(', ')}`)
      console.log(`Local files: ${config.filesDir ?? 'disabled'}`)
      return
    }
    default:
      throw new ApplyOSError('INVALID_INPUT', `Unknown command "${command}". Run applyos-mcp help.`)
  }
}

main().catch((error: unknown) => {
  const usage = (error as { code?: string } | null)?.code?.startsWith('ERR_PARSE_ARGS')
  console.error(error instanceof ApplyOSError || usage ? (error as Error).message : 'applyos-mcp stopped because of an unexpected error.')
  process.exitCode = 1
})

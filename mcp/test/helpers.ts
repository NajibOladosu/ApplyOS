import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ApiClient } from '../src/api.js'
import { loadConfig, type Config } from '../src/config.js'
import { LocalFileAccess } from '../src/local-files.js'
import { signInWithPassword } from '../src/login.js'
import { createServer } from '../src/server.js'
import { SessionManager, SessionStore } from '../src/session.js'
import { VERSION } from '../src/version.js'
import { FakeApplyOS, PASSWORD } from './fake-applyos.js'

export interface World {
  app: FakeApplyOS
  dir: string
  env: Record<string, string>
  config: Config
  connect: (env?: Record<string, string>) => Promise<Client>
  close: () => Promise<void>
}

export async function createWorld(options: { signedIn?: boolean } = {}): Promise<World> {
  const app = await new FakeApplyOS().start()
  const dir = await mkdtemp(path.join(tmpdir(), 'applyos-mcp-test-'))
  const env = { APPLYOS_URL: app.url, APPLYOS_CONFIG_DIR: path.join(dir, 'config') }
  const config = loadConfig(env)
  if (options.signedIn !== false) await signInWithPassword(config, 'ada@example.com', PASSWORD)
  const clients: Client[] = []
  return {
    app, dir, env, config,
    connect: async (extra = {}) => {
      const settings = loadConfig({ ...env, ...extra })
      const files = new LocalFileAccess(settings.filesDir, settings.configDir)
      await files.validate()
      const server = createServer(settings, new ApiClient(new SessionManager(new SessionStore(settings.configDir, settings.appUrl))), files, { version: VERSION })
      const [near, far] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'test', version: '1' })
      await Promise.all([server.connect(far), client.connect(near)])
      clients.push(client)
      return client
    },
    close: async () => {
      await Promise.all(clients.map((client) => client.close()))
      await app.stop()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

/* Tests read tool results as loosely typed JSON, the way a client does. */
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Outcome { isError: boolean; data: any; text: string; content: any[] }

export async function call(client: Client, name: string, args: Record<string, unknown> = {}, options = {}): Promise<Outcome> {
  const result = await client.callTool({ name, arguments: args }, undefined, options)
  const content = result.content as any[]
  const text = content[0].text as string
  let data: any = null
  try {
    data = JSON.parse(text)
  } catch { /* argument errors are plain text */ }
  return { isError: result.isError === true, data, text, content }
}

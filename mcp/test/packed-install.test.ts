import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { allTools } from '../src/tools/index.js'
import { call, createWorld, type World } from './helpers.js'

const run = promisify(execFile)
const packageDir = fileURLToPath(new URL('..', import.meta.url))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

let dir: string
let bin: string
let world: World

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'applyos-mcp-pack-'))
  await run(npm, ['pack', '--ignore-scripts', '--pack-destination', dir], { cwd: packageDir })
  const tarball = (await readdir(dir)).find((file) => file.endsWith('.tgz'))!
  await writeFile(path.join(dir, 'package.json'), '{"private":true}')
  await run(npm, ['install', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline', `./${tarball}`], { cwd: dir })
  bin = path.join(dir, 'node_modules', '.bin', process.platform === 'win32' ? 'applyos-mcp.cmd' : 'applyos-mcp')
  world = await createWorld()
}, 120_000)
afterAll(async () => {
  await world?.close()
  await rm(dir, { recursive: true, force: true })
})

/** Only what a client would pass, so that nothing leaks in from the developer's shell. */
const cleanEnv = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? '', ...world.env, ...extra })
const cli = (args: string[], env: Record<string, string> = {}) =>
  run(bin, args, { cwd: dir, env: cleanEnv(env) }).then(
    (result) => ({ code: 0, ...result }),
    (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
  )

async function start(env: Record<string, string> = {}) {
  const transport = new StdioClientTransport({ command: bin, cwd: dir, env: cleanEnv(env), stderr: 'pipe' })
  let log = ''
  transport.stderr?.on('data', (chunk) => { log += String(chunk) })
  const client = new Client({ name: 'smoke', version: '1' })
  await client.connect(transport)
  return { client, log: () => log }
}

describe('installed package', () => {
  it('contains the build and the documents, but no sources, tests or secrets', async () => {
    const installed = path.join(dir, 'node_modules', 'applyos-mcp')
    expect((await readdir(installed)).sort()).toEqual(['COVERAGE.md', 'LICENSE', 'README.md', 'dist', 'package.json'])
    expect(existsSync(path.join(installed, 'dist', 'cli.js'))).toBe(true)
  })

  it('speaks MCP over stdio with the saved session', async () => {
    const { client, log } = await start()
    try {
      expect(client.getServerVersion()).toMatchObject({ name: 'applyos', version: JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8')).version })
      expect(client.getInstructions()).toContain('ApplyOS')
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(allTools.map((tool) => tool.name))
      const created = await call(client, 'applications_create', { title: 'Engineer' })
      expect(created.isError).toBe(false)
      const listed = await call(client, 'applications_list')
      expect(listed.data.applications).toMatchObject([{ id: created.data.applicationId, title: 'Engineer' }])
      expect(log()).toBe('')
    } finally {
      await client.close()
    }
  })

  it('renews an expired session while running', async () => {
    const { client } = await start()
    try {
      world.app.expireAccessToken()
      expect((await call(client, 'applications_list')).isError).toBe(false)
    } finally {
      await client.close()
    }
  })

  it('starts without a session and explains how to sign in', async () => {
    const { client } = await start({ APPLYOS_CONFIG_DIR: path.join(dir, 'empty') })
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(allTools.map((tool) => tool.name))
      expect((await call(client, 'documents_list')).data).toMatchObject({ error: 'AUTH_REQUIRED' })
    } finally {
      await client.close()
    }
  })

  it('offers help, client setup, status and safe failures on the command line', async () => {
    expect((await cli(['help'])).stdout).toContain('applyos-mcp login')
    expect(JSON.parse((await cli(['config', 'cursor'])).stdout).mcpServers.applyos.args[0]).toMatch(/dist\/cli\.js$/)
    const status = await cli(['status'])
    expect(status.stdout).toContain('ada@example.com')
    expect(status.stdout + status.stderr).not.toContain(world.app.accessToken)
    expect(await cli(['login'])).toMatchObject({ code: 1, stderr: expect.stringContaining('interactive terminal') })
    expect(await cli(['status'], { APPLYOS_URL: 'http://applyos.example' })).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('https') })
    expect(await cli(['serve'], { APPLYOS_FILES_DIR: '/' })).toMatchObject({ code: 1, stderr: expect.stringContaining('dedicated folder') })
  })

  it('signs out', async () => {
    expect((await cli(['logout'])).stderr).toContain('Signed out')
    expect((await cli(['status'])).code).toBe(1)
  })
})

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CLIENT_NAMES, clientConfig } from '../src/clients.js'
import { HOSTED_VERSION } from '../src/hosted.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const text = (file: string) => readFile(root + file, 'utf8')
const HOSTED_URL = 'https://www.applyos.io/api/mcp'
const json = async (file: string) => JSON.parse(await text(file))

describe('release files', () => {
  it('name the same package and version everywhere', async () => {
    const { name, version, mcpName } = await json('mcp/package.json')
    const pinned = ['-y', `${name}@${version}`]
    const lock = await json('mcp/package-lock.json')
    expect([lock.version, lock.packages[''].version]).toEqual([version, version])

    const server = await json('mcp/server.json')
    expect(server).toMatchObject({ name: mcpName, packages: [{ registryType: 'npm', identifier: name, version, transport: { type: 'stdio' } }] })
    expect(server.description.length).toBeLessThanOrEqual(100)

    expect((await json('plugins/applyos/plugin.json')).version).toBe(version)
    expect((await json('plugins/applyos/mcp.json')).mcpServers.applyos.args).toEqual(pinned)
  })

  it('describe the hosted server the same way everywhere', async () => {
    const server = await json('mcp/server.json')
    expect(server.version).toBe(HOSTED_VERSION)
    // The registry never accepts a version twice and shows the highest one, and 0.1.1 is taken by the npm-only entry.
    expect(server.version.localeCompare('0.1.1', undefined, { numeric: true })).toBe(1)
    expect(server.remotes).toEqual([{ type: 'streamable-http', url: HOSTED_URL }])
    expect(await text('lib/mcp-clients.ts')).toContain(`HOSTED_MCP_URL = '${HOSTED_URL}'`)

    expect((await json('plugins/applyos-claude/.claude-plugin/plugin.json')).version).toBe(HOSTED_VERSION)
    expect(await json('plugins/applyos-claude/.mcp.json')).toEqual({ mcpServers: { applyos: { type: 'http', url: HOSTED_URL } } })
  })

  it('keep the Claude plugin remote-only and the Codex plugin local', async () => {
    const files = await readdir(`${root}plugins/applyos-claude`, { recursive: true })
    expect(files.filter((file) => path.extname(file) || path.basename(file) === 'LICENSE').sort()).toEqual([
      '.claude-plugin/plugin.json', '.mcp.json', 'LICENSE', 'README.md', 'assets/applyos-mcp.png', 'skills/applyos/SKILL.md',
    ])
    for (const file of ['.claude-plugin/plugin.json', '.mcp.json', 'README.md', 'skills/applyos/SKILL.md']) {
      expect(await text(`plugins/applyos-claude/${file}`), file).not.toMatch(/npx|applyos-mcp(?!\.png)|"network"|"command"/)
    }
    expect((await json('plugins/applyos/mcp.json')).mcpServers.applyos).toMatchObject({ type: 'stdio', command: 'npx' })
    expect(await readdir(`${root}plugins/applyos`)).not.toContain('.claude-plugin')
  })

  it('pin no other version in the documentation', async () => {
    const { version } = await json('mcp/package.json')
    for (const file of ['mcp/README.md', 'plugins/applyos/README.md', 'plugins/applyos/skills/applyos/SKILL.md']) {
      const pins = [...(await text(file)).matchAll(/applyos-mcp@(\d[\w.-]*)/g)].map((match) => match[1])
      expect(new Set(pins), file).toEqual(new Set([version]))
    }
  })

  it('point both marketplaces at the plugin and its icon', async () => {
    const claude = await json('.claude-plugin/marketplace.json')
    const codex = await json('.agents/plugins/marketplace.json')
    expect(claude.plugins[0]).toMatchObject({ name: 'applyos', source: './plugins/applyos-claude' })
    expect(codex.plugins[0]).toMatchObject({ name: 'applyos', source: { source: 'local', path: './plugins/applyos' } })
    const { icon, license, privacyPolicyUrl } = await json('plugins/applyos-claude/.claude-plugin/plugin.json')
    expect({ license, privacyPolicyUrl }).toEqual({ license: 'MIT', privacyPolicyUrl: 'https://www.applyos.io/privacy' })
    for (const file of [`plugins/applyos-claude/${icon}`, 'plugins/applyos/assets/applyos-mcp.png']) {
      const png = await readFile(root + file)
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([400, 400])
    }
  })

  it('meet the submission rules of the OpenAI plugin directory', async () => {
    const dir = 'plugins/applyos-openai'
    const files = await readdir(root + dir, { recursive: true })
    expect(files.filter((file) => path.extname(file) || path.basename(file) === 'LICENSE').sort()).toEqual([
      'LICENSE', 'README.md', 'assets/applyos-mcp.png', 'mcp.json', 'plugin.json', 'skills/applyos/SKILL.md',
    ])
    // https://developers.openai.com/plugins/deploy/submission#configure-authentication-for-submission
    const site = new URL(HOSTED_URL).origin
    expect((await json(`${dir}/mcp.json`)).mcpServers).toEqual({
      applyos: {
        type: 'streamable-http', url: HOSTED_URL,
        extensions: { 'com.openai': { auth: {
          type: 'oauth', authorizationUrl: `${site}/oauth/authorize`, tokenUrl: `${site}/api/oauth/token`,
          registrationUrl: `${site}/api/oauth/register`, client: { mode: 'dcr' },
        } } },
      },
    })

    const plugin = await json(`${dir}/plugin.json`)
    expect(plugin).toMatchObject({ name: 'applyos', version: HOSTED_VERSION, license: 'MIT' })
    const { interface: listing, review, publication, ...rest } = plugin.extensions['com.openai']
    // References to registered apps and lifecycle hooks are refused.
    expect(rest).toEqual({})
    expect(listing.displayName.length).toBeLessThanOrEqual(30)
    expect(listing.shortDescription.length).toBeLessThanOrEqual(30)
    expect(listing.longDescription.length).toBeLessThanOrEqual(4000)
    expect(listing.defaultPrompt).toHaveLength(3)
    for (const prompt of listing.defaultPrompt) expect(prompt.length).toBeLessThanOrEqual(128)
    for (const url of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) expect(listing[url], url).toMatch(/^https:\/\//)
    for (const image of [listing.logo, listing.composerIcon]) expect(files).toContain(image.replace('./', ''))

    const { positive, negative } = review.test_cases
    expect([positive.length, negative.length]).toEqual([5, 3])
    const coverage = await text('mcp/COVERAGE.md')
    for (const { tools_triggered, expected_behavior } of positive) {
      expect(expected_behavior).toBeTruthy()
      for (const name of tools_triggered.split(', ')) expect(coverage).toContain(`\`${name}\``)
    }
    expect(publication.release_notes).toBeTruthy()
    // Reviewer access belongs in the dashboard and is refused in the package.
    expect(JSON.stringify(plugin)).not.toMatch(/credential|password|reviewer_instructions/i)
  })

  it.each(['applyos', 'applyos-claude', 'applyos-openai'])('names only real tools in the skill of %s', async (plugin) => {
    const skill = await text(`plugins/${plugin}/skills/applyos/SKILL.md`)
    const coverage = await text('mcp/COVERAGE.md')
    const names = [...skill.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1]!)
    expect(names.length).toBeGreaterThan(10)
    expect(names.filter((name) => !coverage.includes(name))).toEqual([])
  })
})

describe('client setup', () => {
  it('covers every client that the README names', async () => {
    const readme = await text('mcp/README.md')
    for (const name of CLIENT_NAMES) {
      expect(readme).toContain(`\`${name}\``)
      expect(clientConfig(name)!.text).toContain('cli.js')
    }
  })

  it('writes valid Antigravity configuration', () => {
    const { where, text: config } = clientConfig('antigravity')!
    expect(where).toContain('~/.gemini/config/mcp_config.json')
    expect(JSON.parse(config).mcpServers.applyos).toMatchObject({ command: process.execPath, args: [expect.stringMatching(/cli\.js$/)] })
  })

  it('installs in Cline without its wizard', () => {
    expect(clientConfig('cline')!.text).toMatch(/^cline mcp install --yes applyos -- /)
  })
})

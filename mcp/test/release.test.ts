import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CLIENT_NAMES, clientConfig } from '../src/clients.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const text = (file: string) => readFile(root + file, 'utf8')
const json = async (file: string) => JSON.parse(await text(file))

describe('release files', () => {
  it('name the same package and version everywhere', async () => {
    const { name, version, mcpName } = await json('mcp/package.json')
    const pinned = ['-y', `${name}@${version}`]
    const lock = await json('mcp/package-lock.json')
    expect([lock.version, lock.packages[''].version]).toEqual([version, version])

    const server = await json('mcp/server.json')
    expect(server).toMatchObject({ name: mcpName, version, packages: [{ registryType: 'npm', identifier: name, version, transport: { type: 'stdio' } }] })
    expect(server.description.length).toBeLessThanOrEqual(100)

    expect((await json('plugins/applyos/.claude-plugin/plugin.json')).version).toBe(version)
    expect((await json('plugins/applyos/plugin.json')).version).toBe(version)
    expect((await json('plugins/applyos/.mcp.json')).mcpServers.applyos.args).toEqual(pinned)
    expect((await json('plugins/applyos/mcp.json')).mcpServers.applyos.args).toEqual(pinned)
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
    expect(claude.plugins[0]).toMatchObject({ name: 'applyos', source: './plugins/applyos' })
    expect(codex.plugins[0]).toMatchObject({ name: 'applyos', source: { source: 'local', path: './plugins/applyos' } })
    const { icon, license, privacyPolicyUrl } = await json('plugins/applyos/.claude-plugin/plugin.json')
    expect({ license, privacyPolicyUrl }).toEqual({ license: 'MIT', privacyPolicyUrl: 'https://www.applyos.io/privacy' })
    const png = await readFile(`${root}plugins/applyos/${icon}`)
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([400, 400])
  })

  it('names only real tools in the skill', async () => {
    const skill = await text('plugins/applyos/skills/applyos/SKILL.md')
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

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { allTools } from '../src/tools/index.js'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
const files = (dir: string) => readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' }).map((file) => path.join(dir, file))

/** Fails when a route is added, renamed or removed without updating this package. */
describe.skipIf(!existsSync(path.join(root, 'app/api')))('coverage of the ApplyOS app', () => {
  const routes = files('app/api').filter((file) => file.endsWith('route.ts'))
    .map((file) => `/${path.dirname(path.relative(path.join('app'), file)).split(path.sep).join('/')}`)

  it('documents every API route', () => {
    const matrix = read('mcp/COVERAGE.md')
    expect(routes.length).toBeGreaterThan(50)
    expect(routes.filter((route) => !matrix.includes(`\`${route}\``))).toEqual([])
  })

  it('documents every tool', () => {
    const matrix = read('mcp/COVERAGE.md')
    expect(allTools.map((tool) => tool.name).filter((name) => !matrix.includes(`\`${name}\``))).toEqual([])
  })

  it('knows every route that fetches a page the user names', () => {
    // The tools that call these routes with an address are left out of the hosted server. See mcp/src/hosted.ts.
    const fetching = files('app/api').filter((file) => file.endsWith('route.ts') && read(file).includes('fetchPublicUrl'))
    expect(fetching.sort()).toEqual(['app/api/apply-kit/parse/route.ts', 'app/api/questions/extract-from-url/route.ts'])
  })

  it('calls only routes that exist', () => {
    const used = files('mcp/src').filter((file) => file.endsWith('.ts')).flatMap((file) => read(file).match(/\/api\/[\w/${}.-]+/g) ?? [])
      .map((route) => route.replace(/\$\{[^}]*documentId\}/, '[id]').replace(/\$\{[^}]*fileType\}/, 'pdf'))
    expect(used.length).toBeGreaterThan(30)
    expect(used.filter((route) => !routes.includes(route))).toEqual([])
  })
})

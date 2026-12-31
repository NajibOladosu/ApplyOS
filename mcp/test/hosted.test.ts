import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { accessNeeded, hostedTool } from '../src/hosted.js'
import { allTools } from '../src/tools/index.js'

const call = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } })

describe('hosted server', () => {
  it('never loads code that reads this computer', () => {
    const seen = new Set<string>()
    const visit = (url: URL) => {
      if (seen.has(url.href)) return
      seen.add(url.href)
      const source = readFileSync(fileURLToPath(url), 'utf8')
      // Type-only imports disappear when the code is built.
      for (const [, specifier] of source.matchAll(/^import (?!type )[\s\S]*?from '([^']+)'/gm)) {
        expect(specifier, url.pathname).not.toMatch(/^node:(fs|os|child_process|http)/)
        if (specifier!.startsWith('.')) visit(new URL(specifier!, url))
      }
    }
    visit(new URL('../src/hosted.ts', import.meta.url))
    expect(seen.size).toBeGreaterThan(10)
  })

  it('offers every tool, without arguments that name local files', () => {
    const local = allTools.filter((tool) => /localFile|saveToFolder/.test(JSON.stringify(tool.input.toJSONSchema()))).map((tool) => tool.name)
    expect(local).toEqual(['documents_upload', 'resume_export', 'profile_import', 'audio_transcribe'])
    for (const tool of allTools.map(hostedTool)) {
      expect(`${tool.description} ${JSON.stringify(tool.input.toJSONSchema())}`).not.toMatch(/localFile|saveToFolder|APPLYOS_FILES_DIR/)
    }
    expect(hostedTool(allTools.find((tool) => tool.name === 'documents_upload')!).input.safeParse({ files: [{ fileName: 'a.txt', localFile: true }] }).success).toBe(false)
  })

  it('works out the access a request needs', () => {
    expect(accessNeeded({ method: 'tools/list' })).toBeNull()
    expect(accessNeeded(call('applications_list'))).toBe('read')
    expect(accessNeeded(call('resume_export'))).toBe('draft')
    expect(accessNeeded([call('applications_list'), call('applications_create')])).toBe('full')
    expect(accessNeeded(call('unknown'))).toBe('read')
    for (const body of [null, 'text', 5, [], [null], { method: 'tools/call' }, { method: 'tools/call', params: null }]) expect(() => accessNeeded(body)).not.toThrow()
  })
})

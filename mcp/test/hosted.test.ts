import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { accessNeeded, hostedTools } from '../src/hosted.js'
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

  it('leaves out every tool that fetches a page the user names', () => {
    const names = hostedTools.map((tool) => tool.name)
    expect(allTools.map((tool) => tool.name).filter((name) => !names.includes(name))).toEqual(['job_parse', 'questions_extract_from_url'])

    // An address may still be saved with an application, where it is only text. A new entry here needs the same check.
    const takesUrl = hostedTools.filter((tool) => JSON.stringify(tool.input.toJSONSchema({ io: 'input' })).includes('"format":"uri"'))
    expect(takesUrl.map((tool) => tool.name)).toEqual(['applications_create', 'applications_update'])
  })

  it('runs Apply Kit on pasted text only', () => {
    const { input } = hostedTools.find((tool) => tool.name === 'apply_kit_run')!
    const documentId = '00000000-0000-4000-8000-000000000001'
    const text = 'We are hiring an engineer in London.'
    expect(input.safeParse({ documentId, text }).success).toBe(true)
    expect(input.safeParse({ documentId }).success).toBe(false)
    expect(input.safeParse({ documentId, url: 'https://jobs.example/1' }).success).toBe(false)
    expect(input.safeParse({ documentId, text, url: 'https://jobs.example/1' }).success).toBe(false)
  })

  it('takes no arguments that name local files', () => {
    const local = allTools.filter((tool) => /localFile|saveToFolder/.test(JSON.stringify(tool.input.toJSONSchema()))).map((tool) => tool.name)
    expect(local).toEqual(['documents_upload', 'resume_export', 'profile_import', 'audio_transcribe'])
    for (const tool of hostedTools) {
      expect(`${tool.description} ${JSON.stringify(tool.input.toJSONSchema())}`).not.toMatch(/localFile|saveToFolder|APPLYOS_FILES_DIR/)
    }
    expect(hostedTools.find((tool) => tool.name === 'documents_upload')!.input.safeParse({ files: [{ fileName: 'a.txt', localFile: true }] }).success).toBe(false)
  })

  it('works out the access a request needs', () => {
    expect(accessNeeded({ method: 'tools/list' })).toBeNull()
    expect(accessNeeded(call('applications_list'))).toBe('read')
    expect(accessNeeded(call('resume_export'))).toBe('draft')
    expect(accessNeeded([call('applications_list'), call('applications_create')])).toBe('full')
    expect(accessNeeded(call('unknown'))).toBe('read')
    // More access would not make a missing tool available, so the client must not be told to ask for it.
    expect(accessNeeded(call('job_parse'))).toBe('read')
    for (const body of [null, 'text', 5, [], [null], { method: 'tools/call' }, { method: 'tools/call', params: null }]) expect(() => accessNeeded(body)).not.toThrow()
  })
})

import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DOCUMENT_TYPES, FileAccess } from '../src/files.js'
import { LocalFileAccess } from '../src/local-files.js'

let root: string
let shared: string
let files: LocalFileAccess
const MAX = 1024 * 1024
const local = (fileName: string) => files.load({ fileName, localFile: true }, DOCUMENT_TYPES, MAX)

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'applyos-files-')))
  shared = path.join(root, 'shared')
  await mkdir(shared)
  await writeFile(path.join(shared, 'resume.txt'), 'Ada Lovelace')
  await writeFile(path.join(root, 'secret.txt'), 'do not read')
  files = new LocalFileAccess(shared, path.join(root, 'config'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('local files', () => {
  it('reads a file from the chosen folder', async () => {
    expect((await local('resume.txt')).bytes.toString()).toBe('Ada Lovelace')
  })

  it.each(['../secret.txt', '/etc/hosts.txt', 'sub/file.txt', '..\\secret.txt', '.hidden.txt', ''])('refuses the name %j', async (name) => {
    await expect(local(name)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('does not follow symbolic or hard links out of the folder', async () => {
    await symlink(path.join(root, 'secret.txt'), path.join(shared, 'soft.txt'))
    await link(path.join(root, 'secret.txt'), path.join(shared, 'hard.txt'))
    await expect(local('soft.txt')).rejects.toThrow(/links/i)
    await expect(local('hard.txt')).rejects.toThrow(/links/i)
  })

  it('is off unless a folder is configured', async () => {
    const off = new LocalFileAccess(null, root)
    await expect(off.load({ fileName: 'resume.txt', localFile: true }, DOCUMENT_TYPES, MAX)).rejects.toThrow(/APPLYOS_FILES_DIR/)
    await expect(off.save('out', 'pdf', Buffer.from('x'))).rejects.toThrow(/APPLYOS_FILES_DIR/)
  })

  it('refuses folders that would expose too much', async () => {
    for (const dir of [homedir(), path.parse(root).root, path.join(root, 'missing')]) {
      await expect(new LocalFileAccess(dir, path.join(root, 'config')).validate()).rejects.toMatchObject({ code: 'CONFIG' })
    }
    await expect(new LocalFileAccess(shared, shared).validate()).rejects.toMatchObject({ code: 'CONFIG' })
    await expect(files.validate()).resolves.toBeUndefined()
  })

  it('never overwrites an existing file', async () => {
    const saved = await files.save('export.pdf', 'pdf', Buffer.from('first'))
    expect(saved).toBe(path.join(shared, 'export.pdf'))
    await expect(files.save('export', 'pdf', Buffer.from('second'))).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await readFile(saved, 'utf8')).toBe('first')
  })
})

describe('inline content', () => {
  const load = (input: Parameters<FileAccess['load']>[0], max = MAX) => files.load(input, DOCUMENT_TYPES, max)

  it('needs exactly one source of a supported type and size', async () => {
    await expect(load({ fileName: 'a.txt' })).rejects.toThrow(/exactly one/)
    await expect(load({ fileName: 'a.txt', text: 'a', localFile: true })).rejects.toThrow(/exactly one/)
    await expect(load({ fileName: 'a.exe', text: 'a' })).rejects.toThrow(/supported/)
    await expect(load({ fileName: 'a.pdf', text: 'a' })).rejects.toThrow(/text only/)
    await expect(load({ fileName: 'a.pdf', contentBase64: 'not base64!' })).rejects.toThrow(/base64/)
    await expect(load({ fileName: 'a.txt', text: 'abc' }, 2)).rejects.toThrow(/larger/)
  })
})

import { constants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { ApplyOSError } from './errors.ts'
import { FileAccess, localFilesDisabled, plainFileName, tooLarge } from './files.ts'

/**
 * Local file access is off unless the user sets APPLYOS_FILES_DIR, and then it
 * covers only regular files directly inside that folder.
 */
export class LocalFileAccess extends FileAccess {
  constructor(private readonly dir: string | null, private readonly configDir: string) {
    super()
  }

  override get enabled(): boolean {
    return this.dir !== null
  }

  /** Rejects folders that would expose far more than resumes, including the saved session. */
  async validate(): Promise<void> {
    if (!this.dir) return
    const dir = await realpath(this.dir).catch(() => null)
    if (!dir || !(await stat(dir)).isDirectory()) {
      throw new ApplyOSError('CONFIG', 'APPLYOS_FILES_DIR must be an existing folder.')
    }
    const configDir = await realpath(this.configDir).catch(() => path.resolve(this.configDir))
    const home = await realpath(homedir()).catch(() => homedir())
    if (dir === path.parse(dir).root || dir === home || dir === configDir) {
      throw new ApplyOSError('CONFIG', 'APPLYOS_FILES_DIR must be a dedicated folder, not your home folder, a drive root or the ApplyOS config folder.')
    }
  }

  /** Creates a new file. An existing file is never overwritten. */
  override async save(fileName: string, extension: string, bytes: Buffer): Promise<string> {
    const base = plainFileName(fileName).replace(new RegExp(`\\.${extension}$`, 'i'), '')
    const target = path.join(await this.directory(), `${base}.${extension}`)
    try {
      const handle = await open(target, 'wx', 0o600)
      try {
        await handle.writeFile(bytes)
      } finally {
        await handle.close()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ApplyOSError('CONFLICT', `"${base}.${extension}" already exists. Choose another name.`)
      }
      throw new ApplyOSError('CONFIG', 'Could not write to APPLYOS_FILES_DIR.')
    }
    return target
  }

  protected override async readLocal(name: string, maxBytes: number): Promise<Buffer> {
    const target = path.join(await this.directory(), name)
    // O_NOFOLLOW refuses a symlink that points outside the folder. Windows lacks it, so check first.
    const link = await lstat(target).then((info) => info.isSymbolicLink(), () => false)
    const handle = link ? null : await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null)
    if (!handle) throw new ApplyOSError('NOT_FOUND', `"${name}" was not found in APPLYOS_FILES_DIR (links are not followed).`)
    try {
      const info = await handle.stat()
      // A hard link could expose a file from elsewhere on the disk.
      if (!info.isFile() || info.nlink > 1) {
        throw new ApplyOSError('INVALID_INPUT', `"${name}" is not a regular file. Links are not followed.`)
      }
      if (info.size > maxBytes) throw tooLarge(name, maxBytes)
      return await handle.readFile()
    } finally {
      await handle.close()
    }
  }

  private async directory(): Promise<string> {
    if (!this.dir) throw localFilesDisabled()
    return realpath(this.dir)
  }
}

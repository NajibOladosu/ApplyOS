import { constants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { ApplyOSError } from './errors.js'

export const DOCUMENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
}

export const AUDIO_TYPES: Record<string, string> = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
}

export interface FileInput {
  fileName: string
  text?: string
  contentBase64?: string
  localFile?: boolean
}

export interface LoadedFile {
  name: string
  mimeType: string
  bytes: Buffer
}

export function mimeTypeFor(fileName: string, types: Record<string, string>): string {
  const type = types[path.extname(fileName).slice(1).toLowerCase()]
  if (!type) throw new ApplyOSError('INVALID_INPUT', `"${fileName}" is not a supported type. Use: ${Object.keys(types).join(', ')}.`)
  return type
}

function plainFileName(name: string): string {
  if (!name || name.length > 200 || name.startsWith('.') || /[\\/\0]/.test(name)) {
    throw new ApplyOSError('INVALID_INPUT', 'File names must be plain names without folders or a leading dot.')
  }
  return name
}

/**
 * Local file access is off unless the user sets APPLYOS_FILES_DIR, and then it
 * covers only regular files directly inside that folder.
 */
export class FileAccess {
  constructor(private readonly dir: string | null, private readonly configDir: string) {}

  get enabled(): boolean {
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

  async load(input: FileInput, types: Record<string, string>, maxBytes: number): Promise<LoadedFile> {
    const name = plainFileName(input.fileName)
    const mimeType = mimeTypeFor(name, types)
    const sources = [input.text !== undefined, input.contentBase64 !== undefined, input.localFile === true].filter(Boolean)
    if (sources.length !== 1) {
      throw new ApplyOSError('INVALID_INPUT', 'Provide exactly one of: text, contentBase64 or localFile: true.')
    }

    let bytes: Buffer
    if (input.text !== undefined) {
      if (!mimeType.startsWith('text/') && mimeType !== 'application/json') {
        throw new ApplyOSError('INVALID_INPUT', 'Use text only for .txt, .md and .json files.')
      }
      bytes = Buffer.from(input.text, 'utf8')
    } else if (input.contentBase64 !== undefined) {
      const encoded = input.contentBase64.replace(/\s/g, '')
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new ApplyOSError('INVALID_INPUT', 'contentBase64 is not valid base64.')
      bytes = Buffer.from(encoded, 'base64')
    } else {
      bytes = await this.readLocal(name, maxBytes)
    }

    if (bytes.length === 0) throw new ApplyOSError('INVALID_INPUT', `"${name}" is empty.`)
    if (bytes.length > maxBytes) throw tooLarge(name, maxBytes)
    return { name, mimeType, bytes }
  }

  /** Creates a new file. An existing file is never overwritten. */
  async save(fileName: string, extension: string, bytes: Buffer): Promise<string> {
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

  private async readLocal(name: string, maxBytes: number): Promise<Buffer> {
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
    if (!this.dir) {
      throw new ApplyOSError(
        'CONFIG',
        'Local files are disabled. The user can set APPLYOS_FILES_DIR to a dedicated folder in the MCP client configuration.',
      )
    }
    return realpath(this.dir)
  }
}

function tooLarge(name: string, maxBytes: number): ApplyOSError {
  return new ApplyOSError('INVALID_INPUT', `"${name}" is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB.`)
}

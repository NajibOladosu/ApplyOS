import path from 'node:path'
import { ApplyOSError } from './errors.ts'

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

export function plainFileName(name: string): string {
  if (!name || name.length > 200 || name.startsWith('.') || /[\\/\0]/.test(name)) {
    throw new ApplyOSError('INVALID_INPUT', 'File names must be plain names without folders or a leading dot.')
  }
  return name
}

/** Files that arrive inside a tool call. This class never touches a disk; LocalFileAccess adds that. */
export class FileAccess {
  get enabled(): boolean {
    return false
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

  async save(_fileName: string, _extension: string, _bytes: Buffer): Promise<string> {
    throw localFilesDisabled()
  }

  protected async readLocal(_name: string, _maxBytes: number): Promise<Buffer> {
    throw localFilesDisabled()
  }
}

export const localFilesDisabled = () =>
  new ApplyOSError(
    'CONFIG',
    'Local files are disabled. The user can set APPLYOS_FILES_DIR to a dedicated folder in the MCP client configuration.',
  )

export function tooLarge(name: string, maxBytes: number): ApplyOSError {
  return new ApplyOSError('INVALID_INPUT', `"${name}" is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB.`)
}

import { z } from 'zod'
import type { ApiClient } from './api.ts'
import type { Config, Toolset } from './config.ts'
import type { FileAccess } from './files.ts'
import type { DraftStore } from './resume.ts'

/**
 * What a tool does to saved data:
 * - read: nothing changes and no AI runs
 * - draft: may run AI or write an export, but no ApplyOS record changes
 * - write: creates or changes ApplyOS records
 */
export type Effect = 'read' | 'draft' | 'write'

export interface ToolContext {
  api: ApiClient
  files: FileAccess
  config: Pick<Config, 'access' | 'appUrl' | 'toolsets'>
  drafts: DraftStore
  signal: AbortSignal
  progress: (message: string, done?: number, total?: number) => void
}

/** A tool returns this to hand a binary file to the client next to its JSON result. */
export class FileResult {
  constructor(readonly data: unknown, readonly file: { name: string; mimeType: string; bytes: Buffer }) {}
}

export interface Tool {
  name: string
  toolset: Toolset
  title: string
  description: string
  effect: Effect
  /** Consumes the user's ApplyOS AI allowance or their own provider billing. */
  usesAI: boolean
  /** Replaces or deletes existing content. */
  destructive: boolean
  input: z.ZodObject
  run: (args: never, context: ToolContext) => Promise<unknown>
}

type Definition<Shape extends z.ZodRawShape> = Omit<Tool, 'input' | 'run' | 'usesAI' | 'destructive'> & {
  usesAI?: boolean
  destructive?: boolean
  input: Shape
  run: (args: z.output<z.ZodObject<Shape>>, context: ToolContext) => Promise<unknown>
}

export function defineTool<Shape extends z.ZodRawShape>(definition: Definition<Shape>): Tool {
  return {
    usesAI: false,
    destructive: false,
    ...definition,
    // Strict: a misspelled argument should fail loudly instead of being ignored.
    input: z.strictObject(definition.input),
  } as Tool
}

const EFFECTS: Record<Effect, string> = {
  read: 'Read-only.',
  draft: 'Does not change ApplyOS records.',
  write: 'Changes saved ApplyOS data.',
}

export function describeTool(tool: Tool): string {
  return [
    tool.description,
    EFFECTS[tool.effect],
    tool.destructive ? 'Replaces or deletes existing content.' : '',
    tool.usesAI ? 'Uses AI quota.' : '',
  ].filter(Boolean).join(' ')
}

export const id = (what: string) => z.uuid().describe(`${what} ID (UUID).`)
/** Escapes a value for PostgREST's `in.(...)` and `or=(...)` lists. */
export const quoted = (value: string) => `"${value.replace(/(["\\])/g, '\\$1')}"`
export const inList = (values: string[]) => `in.(${values.map(quoted).join(',')})`

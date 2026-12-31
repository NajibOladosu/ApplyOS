import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ApplyOSError } from './errors.ts'

/** The editor's document format (TipTap JSON). */
export interface ResumeNode {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>
  content?: ResumeNode[]
}

export const BLOCK_TYPES = ['h1', 'h2', 'h3', 'paragraph', 'bullet'] as const

export const blockSchema = z.strictObject({
  type: z.enum(BLOCK_TYPES),
  content: z.string().max(5000),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  align: z.enum(['left', 'center', 'right', 'justify']).optional(),
})
export type ResumeBlock = z.infer<typeof blockSchema>

export const TEMPLATE_IDS = ['ats', 'modern', 'classic', 'compact', 'two-column', 'photo-header'] as const
export const templateSchema = z.enum(TEMPLATE_IDS)

/** The same mapping the web editor uses to open block content. */
export function blocksToDoc(blocks: ResumeBlock[]): ResumeNode {
  const content: ResumeNode[] = []
  let bullets: ResumeNode[] | null = null
  for (const block of blocks) {
    const marks = (['bold', 'italic', 'underline'] as const).filter((mark) => block[mark]).map((type) => ({ type }))
    const attrs = block.align && block.align !== 'left' ? { textAlign: block.align } : {}
    const text = block.content ? [{ type: 'text', text: block.content, ...(marks.length ? { marks } : {}) }] : []
    if (block.type === 'bullet') {
      if (!bullets) {
        bullets = []
        content.push({ type: 'bulletList', content: bullets })
      }
      bullets.push({ type: 'listItem', content: [{ type: 'paragraph', attrs, content: text }] })
      continue
    }
    bullets = null
    content.push(block.type === 'paragraph'
      ? { type: 'paragraph', attrs, content: text }
      : { type: 'heading', attrs: { level: Number(block.type[1]), ...attrs }, content: text })
  }
  return { type: 'doc', content }
}

/** Simplifies editor content into blocks. `lossless` is false when formatting was dropped. */
export function docToBlocks(doc: ResumeNode): { blocks: ResumeBlock[]; lossless: boolean } {
  const blocks: ResumeBlock[] = []
  let lossless = true

  const addText = (node: ResumeNode, type: ResumeBlock['type']) => {
    const parts = (node.content ?? []).filter((child) => child.type === 'text' || child.type === 'hardBreak')
    if (parts.length !== (node.content ?? []).length) lossless = false
    const texts = parts.filter((part) => part.type === 'text')
    const markSets = texts.map((part) => (part.marks ?? []).map((mark) => mark.type ?? '').sort().join(','))
    const known = (markSets[0] ?? '').split(',').filter(Boolean)
    if (new Set(markSets).size > 1 || known.some((mark) => !['bold', 'italic', 'underline'].includes(mark))) lossless = false
    if (parts.length !== texts.length) lossless = false
    const uniform = new Set(markSets).size === 1 ? known : []
    const align = node.attrs?.textAlign
    blocks.push({
      type,
      content: parts.map((part) => (part.type === 'hardBreak' ? '\n' : part.text ?? '')).join(''),
      ...(uniform.includes('bold') ? { bold: true } : {}),
      ...(uniform.includes('italic') ? { italic: true } : {}),
      ...(uniform.includes('underline') ? { underline: true } : {}),
      ...(align === 'center' || align === 'right' || align === 'justify' ? { align } : {}),
    })
  }

  const visit = (node: ResumeNode, inList: boolean) => {
    if (node.type === 'heading') {
      const level = Number(node.attrs?.level)
      if (level > 3) lossless = false
      addText(node, level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3')
    } else if (node.type === 'paragraph') {
      addText(node, inList ? 'bullet' : 'paragraph')
    } else {
      if (!['doc', 'bulletList', 'listItem'].includes(node.type ?? '')) lossless = false
      if (node.type === 'listItem' && (node.content ?? []).length !== 1) lossless = false
      for (const child of node.content ?? []) visit(child, inList || node.type === 'listItem')
    }
  }
  visit(doc, false)
  return { blocks, lossless }
}

export function blocksToText(blocks: ResumeBlock[]): string {
  return blocks.map((block) => (block.type === 'bullet' ? `- ${block.content}` : block.content)).join('\n').trim()
}

/** The node types that the web editor can open. */
const NODE_TYPES = new Set([
  'doc', 'paragraph', 'heading', 'text', 'bulletList', 'orderedList', 'listItem', 'hardBreak', 'horizontalRule',
  'blockquote', 'codeBlock',
])
const MAX_NODES = 5000
const MAX_DEPTH = 20

/** Saved versions cannot be edited or repaired later, so malformed content is refused up front. */
export function checkDoc(value: unknown): ResumeNode {
  let nodes = 0
  const fail = (reason: string): never => {
    throw new ApplyOSError('INVALID_INPUT', `contentJson ${reason}.`)
  }
  const visit = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return fail('contains something that is not a node')
    const { type, text, content } = node as ResumeNode
    if (typeof type !== 'string' || !NODE_TYPES.has(type)) fail(`has an unsupported node type: ${String(type).slice(0, 40)}`)
    if (++nodes > MAX_NODES) fail('is too large')
    if (depth > MAX_DEPTH) fail('is nested too deeply')
    if (type === 'text' && (typeof text !== 'string' || text === '')) fail('has a text node without text')
    if (content !== undefined && !Array.isArray(content)) fail('has a node whose content is not a list')
    for (const child of content ?? []) visit(child, depth + 1)
  }
  visit(value, 0)
  const doc = value as ResumeNode
  if (doc.type !== 'doc') fail('must have a "doc" node at the top')
  if (!blocksToText(docToBlocks(doc).blocks)) fail('has no text')
  return doc
}

export interface ResumeDraft {
  documentId: string
  applicationId: string | null
  content: ResumeNode
  templateId: (typeof TEMPLATE_IDS)[number]
}

/** Where unsaved results wait for review. Implementations must return a draft only to the user who made it. */
export interface DraftStore {
  add(userId: string, draft: ResumeDraft): string | Promise<string>
  get(userId: string, id: string): ResumeDraft | Promise<ResumeDraft>
}

/**
 * Unsaved results, kept in memory so that reviewing, exporting and saving a
 * tailored resume does not require the model to copy the whole document back.
 */
export class ResumeDrafts implements DraftStore {
  private readonly drafts = new Map<string, ResumeDraft & { userId: string }>()

  add(userId: string, draft: ResumeDraft): string {
    const id = randomUUID()
    this.drafts.set(id, { ...draft, userId })
    if (this.drafts.size > 20) this.drafts.delete(this.drafts.keys().next().value!)
    return id
  }

  get(userId: string, id: string): ResumeDraft {
    const draft = this.drafts.get(id)
    // The user can sign in as someone else while this process keeps running.
    if (!draft || draft.userId !== userId) {
      throw new ApplyOSError('NOT_FOUND', 'That draft is no longer available. Drafts last until this MCP server restarts. Create it again.')
    }
    return draft
  }
}

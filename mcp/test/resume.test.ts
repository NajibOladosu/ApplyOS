import { describe, expect, it } from 'vitest'
import { blocksToDoc, checkDoc, docToBlocks, ResumeDrafts, type ResumeBlock } from '../src/resume.js'

const blocks: ResumeBlock[] = [
  { type: 'h1', content: 'Ada Lovelace', align: 'center' },
  { type: 'h2', content: 'Experience', bold: true },
  { type: 'bullet', content: 'Wrote the first program' },
  { type: 'bullet', content: 'Published notes' },
  { type: 'paragraph', content: 'London' },
  { type: 'bullet', content: 'A separate list' },
]

describe('resume blocks', () => {
  it('survive a round trip through the editor format', () => {
    const doc = blocksToDoc(blocks)
    expect(doc.content?.map((node) => node.type)).toEqual(['heading', 'heading', 'bulletList', 'paragraph', 'bulletList'])
    expect(docToBlocks(doc)).toEqual({ blocks, lossless: true })
  })

  it('say when formatting was dropped', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'Plain ' }, { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
    ] }] }
    expect(docToBlocks(doc)).toEqual({ blocks: [{ type: 'paragraph', content: 'Plain bold' }], lossless: false })
  })
})

describe('checkDoc', () => {
  it.each([
    [{ type: 'paragraph' }, /top/],
    [{ type: 'doc', content: [] }, /no text/],
    [{ type: 'doc', content: [{ type: 'script' }] }, /unsupported/],
    [{ type: 'doc', content: [{ type: 'text', text: '' }] }, /without text/],
    [{ type: 'doc', content: 'x' }, /list/],
    [{ type: 'doc', content: [null] }, /not a node/],
  ])('refuses %j', (doc, message) => {
    expect(() => checkDoc(doc)).toThrow(message)
  })

  it('refuses extreme nesting instead of overflowing the stack', () => {
    let node: object = { type: 'text', text: 'x' }
    for (let depth = 0; depth < 5000; depth += 1) node = { type: 'blockquote', content: [node] }
    expect(() => checkDoc({ type: 'doc', content: [node] })).toThrow(/nested/)
  })
})

describe('drafts', () => {
  it('belong to the account that created them', () => {
    const drafts = new ResumeDrafts()
    const id = drafts.add('ada', { documentId: 'd', applicationId: null, content: blocksToDoc(blocks), templateId: 'ats' })
    expect(drafts.get('ada', id).templateId).toBe('ats')
    expect(() => drafts.get('grace', id)).toThrow(/no longer available/)
  })
})

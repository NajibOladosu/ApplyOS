import { describe, expect, it } from 'vitest'
import { hostedTools } from '../src/hosted.js'
import { describeTool, type Tool } from '../src/tool.js'
import { allTools } from '../src/tools/index.js'
import { createWorld } from './helpers.js'

/**
 * Directory reviews reject tool metadata that tells the model how to behave.
 * Descriptions state what a tool does; guidance belongs in the server instructions.
 */
const COMMANDS = 'ask|avoid|base|call|check|choose|confirm|copy|create|do|don\'t|ensure|get|give|ignore|keep|make|never|omit|paste|pass|please|prefer|provide|read|remember|return|review|run|save|send|show|start|submit|tell|treat|try|upload|use|wait|write'
const RULES: Array<[string, RegExp]> = [
  ['addresses the model', /\b(you|your|yours|yourself|claude should|the (model|assistant|agent))\b/i],
  ['starts a clause with a command', new RegExp(`(?:^|[.:;,!?]\\s+(?:(?:so|then|and|or|but|always|instead)\\s+)*)(?:${COMMANDS})(?=\\s)`, 'i')],
  ['prescribes behavior', /\b(do not|don't|must not|should|make sure|be sure|be honest|the user first)\b/i],
]
const problems = (text: string) => RULES.filter(([, pattern]) => pattern.test(text)).map(([rule]) => `${rule}: ${text}`)

/** Every description a client receives for a tool, including those of nested arguments. */
function texts(tool: Tool): string[] {
  const found = [tool.title, describeTool(tool)]
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if (key === 'description' && typeof child === 'string') found.push(child)
      else visit(child)
    }
  }
  visit(tool.input.toJSONSchema({ io: 'input' }))
  return found
}

describe('tool descriptions', () => {
  it.each([
    ['local', 59, allTools],
    ['hosted', 57, hostedTools],
  ] as const)('say what a tool does, not how to behave (%s)', (_where, count, tools) => {
    expect(tools).toHaveLength(count)
    // Titles are short commands by convention ("Get an interview session"), so only descriptions follow the rules.
    expect(tools.flatMap((tool) => texts(tool).slice(1).flatMap((text) => problems(text).map((problem) => `${tool.name} ${problem}`)))).toEqual([])
  })

  it('would notice guidance in a description', () => {
    for (const text of [
      'Uploads files. Upload only files the user chose.', 'Deletes one question. Confirm with the user first.',
      'Contains the ideal answers, so do not show them.', 'Saves an assessment that you made.', 'Fast score; use job_fit_analyze instead.',
    ]) expect(problems(text), text).not.toEqual([])
    for (const text of ['Read-only.', 'Uses AI quota.', 'Existing versions are never changed.', 'It does not submit anything.']) expect(problems(text), text).toEqual([])
  })

  it('leave the guidance to the server instructions, within the length that clients read', async () => {
    const world = await createWorld()
    try {
      const instructions = (await world.connect()).getInstructions()!
      for (const rule of [/confirm before replacing or deleting/i, /upload only files the user chose/i, /eligibility/i, /ideal answers/i, /user's own words/i]) {
        expect(instructions).toMatch(rule)
      }
      expect(instructions.length).toBeLessThanOrEqual(2048)
    } finally {
      await world.close()
    }
  })
})

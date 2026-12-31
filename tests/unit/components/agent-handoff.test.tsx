import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentHandoffHost } from '@/components/agent-handoff/agent-handoff-host'
import { closeAgentHandoff, offerAgentHandoff } from '@/components/agent-handoff/store'
import { AgentHandoffDemo } from '@/components/marketing/agent-handoff-demo'
import { buildHandoff } from '@/lib/agent-handoff'

const task = { kind: 'cover-letter', applicationId: 'app-1' } as const

afterEach(() => {
  act(() => closeAgentHandoff())
  cleanup()
})

describe('agent handoff dialog', () => {
  it('opens for the hosted limit, copies the prompt and returns focus', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    render(<><button>Generate</button><AgentHandoffHost /></>)
    screen.getByText('Generate').focus()

    act(() => { expect(offerAgentHandoff({ code: 'HOSTED_AI_LIMIT', error: 'x', retryAfter: 720 }, task)).toBe(true) })
    const dialog = await screen.findByRole('dialog', { name: /Your agent can write this cover letter/ })
    expect(dialog).toHaveTextContent('unchanged. Paste this')
    expect(dialog).toHaveTextContent('again in about 12 minutes')
    fireEvent.click(screen.getByRole('button', { name: /Copy prompt/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(buildHandoff(task).prompt))

    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(screen.getByText('Generate')).toHaveFocus())
    expect(fetch).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it.each(['HOSTED_AI_BUSY', 'AI_CONNECTION', 'APP_RATE_LIMIT', undefined])('stays closed for %s', (code) => {
    render(<AgentHandoffHost />)
    act(() => { expect(offerAgentHandoff({ code, error: 'x' }, task)).toBe(false) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('homepage example', () => {
  it('saves a piece only after approval, then moves to the next empty one', () => {
    render(<AgentHandoffDemo />)
    const letter = screen.getByRole('button', { name: /^Cover letter/ })
    expect(letter).toHaveTextContent('Empty')
    fireEvent.click(screen.getByRole('button', { name: 'Approve and save' }))
    expect(letter).toHaveTextContent('Saved')
    fireEvent.click(screen.getByRole('button', { name: 'Next: question' }))
    expect(screen.getByRole('button', { name: /^Question/ })).toHaveAttribute('aria-pressed', 'true')
  })
})

"use client"

import { useState } from "react"
import Link from "next/link"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { ArrowUpRight, X } from "lucide-react"
import { Dialog, DialogOverlay, DialogPortal, DialogDescription, DialogTitle } from "@/shared/ui/dialog"
import { buildHandoff } from "@/lib/agent-handoff"
import { formatWait } from "@/lib/ai-errors"
import { CopyButton } from "./copy-button"
import type { HandoffRequest } from "./store"

/**
 * Shown when ApplyOS's shared AI allowance is used up. It never retries: the
 * person chooses between their own agent, their own API key and waiting.
 * Links open a new tab so unsaved work on this page stays put.
 */
export function AgentHandoffDialog({ request, onClose }: { request: HandoffRequest; onClose: () => void }) {
  const { action, kept, prompt } = buildHandoff(request.task)
  // There is no trigger element, so Radix cannot know where focus came from.
  const [cameFrom] = useState(() => document.activeElement)

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogPortal>
        {/* Above the app's own modals (z-50), which can be open underneath. */}
        <DialogOverlay className="z-[90]" />
        <DialogPrimitive.Content
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (cameFrom instanceof HTMLElement && cameFrom.isConnected) cameFrom.focus()
          }}
          className="fixed inset-x-0 bottom-0 z-[91] max-h-[92dvh] overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl focus-visible:outline-none sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[calc(100%-2rem)] sm:max-w-xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-7"
        >
          <DialogTitle className="pr-10 font-display text-2xl font-bold leading-tight tracking-[-0.025em] text-foreground">
            ApplyOS AI is at its limit. Your agent can {action}.
          </DialogTitle>
          <DialogDescription className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
            {`${kept} Paste this into Claude, Codex or any agent connected to ApplyOS. It uses your agent’s own plan, not ApplyOS AI.`}
          </DialogDescription>

          <div className="mt-5 overflow-hidden rounded-xl border border-border bg-background">
            <pre tabIndex={0} aria-label="Prompt for your agent" className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words p-4 font-sans text-[13.5px] leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
              {prompt}
            </pre>
          </div>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <CopyButton
              text={prompt}
              label="Prompt for your agent"
              className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-5 sm:flex-1 text-sm font-semibold text-primary-foreground transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 active:translate-y-0"
            >
              Copy prompt
            </CopyButton>
            <Link
              href="/mcp#connect"
              target="_blank"
              className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-5 sm:flex-1 text-sm font-semibold text-foreground transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Connect an agent
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only">(opens a new tab)</span>
            </Link>
          </div>

          <p className="mt-5 border-t border-border/70 pt-4 text-[13px] leading-relaxed text-muted-foreground">
            {request.retryAfter ? `You can try ApplyOS AI again in ${formatWait(request.retryAfter)}. ` : "You can try ApplyOS AI again later. "}
            Or{" "}
            <Link href="/settings#api-keys" target="_blank" className="font-medium text-foreground underline underline-offset-4 hover:text-primary-strong dark:hover:text-primary">
              use your own API key<span className="sr-only"> (opens a new tab)</span>
            </Link>
            , billed by your provider. When your agent has saved its work, reload this page to see it.
          </p>

          <DialogPrimitive.Close className="absolute right-4 top-4 inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Close and keep working</span>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  )
}

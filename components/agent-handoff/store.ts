"use client"

import { useSyncExternalStore } from "react"
import { HostedAILimitError, hostedLimitFrom } from "@/lib/ai-errors"
import type { HandoffTask } from "@/lib/agent-handoff"

export interface HandoffRequest {
  task: HandoffTask
  retryAfter?: number
}

let current: HandoffRequest | null = null
const listeners = new Set<() => void>()

function publish(next: HandoffRequest | null) {
  current = next
  listeners.forEach((listener) => listener())
}

/**
 * Opens the handoff dialog when `problem` (a response body, stream event or
 * error) says ApplyOS's shared AI allowance is used up. Returns false for every
 * other problem, so callers keep their normal error handling.
 */
export function offerAgentHandoff(problem: unknown, task: HandoffTask): boolean {
  const limit = problem instanceof HostedAILimitError ? problem : hostedLimitFrom(problem)
  if (!limit) return false
  publish({ task, retryAfter: limit.retryAfter })
  return true
}

export function closeAgentHandoff() {
  publish(null)
}

export function useHandoffRequest(): HandoffRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
    () => null,
  )
}

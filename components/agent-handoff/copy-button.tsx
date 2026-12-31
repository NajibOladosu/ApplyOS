"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Copy } from "lucide-react"
import { cn } from "@/shared/lib/utils"

interface CopyButtonProps {
  text: string
  /** What is copied, for screen readers: "Copy Claude Code command". */
  label: string
  children?: React.ReactNode
  className?: string
}

export function CopyButton({ text, label, children, className }: CopyButtonProps) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setState("copied")
    } catch {
      // Blocked clipboard: the text stays selectable next to the button.
      setState("failed")
    }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setState("idle"), 2400)
  }

  const Icon = state === "copied" ? Check : Copy
  return (
    <button type="button" onClick={copy} aria-label={children ? undefined : label} className={className}>
      <Icon className={cn("h-4 w-4 shrink-0", state === "copied" && "motion-safe:animate-in motion-safe:zoom-in-75")} aria-hidden="true" />
      {children ? <span>{state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : children}</span> : null}
      <span role="status" className="sr-only">
        {state === "copied" ? `${label}: copied` : state === "failed" ? "Copying was blocked. Select the text and copy it." : ""}
      </span>
    </button>
  )
}

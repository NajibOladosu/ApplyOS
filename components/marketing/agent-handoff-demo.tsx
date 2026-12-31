"use client"

import * as React from "react"
import { motion, MotionConfig } from "framer-motion"
import { Check, RotateCcw } from "lucide-react"
import { CopyButton } from "@/components/agent-handoff/copy-button"
import { AGENT_PROMPTS } from "@/lib/mcp-clients"
import { cn } from "@/shared/lib/utils"

const EASE = [0.22, 1, 0.36, 1] as const

/** A fictional job. The work shown is a sample, labelled as one in the interface. */
const JOB = { title: "Exhibition producer", company: "Northlight Museum" }

const PIECES = [
  {
    id: "fit",
    name: "Job fit",
    ask: "How well does my resume fit the Northlight job?",
    reads: "The job post and your resume",
    draft:
      "Strong match. You have produced four touring shows and managed lenders in three countries. The post also asks for budget ownership, which your resume mentions only once. Move it up.",
    kept: "Strong match. One gap: budget ownership.",
  },
  {
    id: "letter",
    name: "Cover letter",
    ask: "Write the cover letter for Northlight. Show me before you save it.",
    reads: "The job post, your resume and the job fit",
    draft:
      "Your post says the winter show has eleven weeks and no fixed floor plan. In 2023 I opened Salt Roads in nine, with loans from six collections and a gallery that was still being rewired. I would like to bring that calm to Northlight.",
    kept: "Your post says the winter show has eleven weeks and no fixed floor plan.",
  },
  {
    id: "question",
    name: "Question",
    ask: "Answer their question about a time a lender withdrew.",
    reads: "The question, your resume and your other answers",
    draft:
      "Two weeks before Salt Roads opened, a lender withdrew the centrepiece. I moved a smaller navigation chart into its place, rewrote the first room around it, and told the press before they asked.",
    kept: "Two weeks before Salt Roads opened, a lender withdrew the centrepiece.",
  },
  {
    id: "interview",
    name: "Interview",
    ask: "Interview me for this job, one question at a time.",
    reads: "The job post and your saved answers",
    draft:
      "Clear story and a real result. You waited until the end to say what you decided, so lead with it next time. Then give the budget figure you left out.",
    kept: "Lead with the decision, then give the figure.",
  },
] as const

type PieceId = (typeof PIECES)[number]["id"]

const promptFor = (title: string) => AGENT_PROMPTS.find((entry) => entry.title === title)!.prompt

const PROMPTS: Record<PieceId, string> = {
  fit: promptFor("Start an application"),
  letter: promptFor("Write a cover letter"),
  question: promptFor("Answer the open questions"),
  interview: promptFor("Practise an interview"),
}

/** Inline, so framer-motion keeps the corners round while the slip changes size. */
const SLIP_RADIUS = 16

const START: PieceId[] = ["fit"]

export function AgentHandoffDemo() {
  const [selected, setSelected] = React.useState<PieceId>("letter")
  const [saved, setSaved] = React.useState<PieceId[]>(START)
  const [announcement, setAnnouncement] = React.useState("")
  const actionRef = React.useRef<HTMLButtonElement>(null)

  const piece = PIECES.find((candidate) => candidate.id === selected)!
  const isSaved = saved.includes(selected)
  const next = PIECES.find((candidate) => !saved.includes(candidate.id))

  const act = () => {
    if (!isSaved) {
      setSaved([...saved, selected])
      setAnnouncement(`${piece.name} saved to the application.`)
    } else if (next) {
      setSelected(next.id)
      setAnnouncement(`${next.name} draft shown.`)
    } else {
      setSaved(START)
      setSelected("letter")
      setAnnouncement("Example reset.")
    }
    actionRef.current?.focus()
  }

  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.65, ease: EASE }}>
      <figure className="grid overflow-hidden rounded-2xl border border-border bg-card shadow-[0_24px_60px_-48px_rgba(0,0,0,0.35)] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <figcaption className="sr-only">
          Example of an agent filling in a job application that is stored in ApplyOS.
        </figcaption>

        <div className="border-b border-border p-5 sm:p-7 lg:border-b-0 lg:border-r">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-display text-xl font-bold tracking-[-0.02em] text-foreground">{JOB.title}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{JOB.company}</p>
            </div>
            <span className="shrink-0 pt-1 text-xs text-muted-foreground">Example in ApplyOS</span>
          </div>

          <ul className="mt-5 grid gap-2">
            {PIECES.map((item) => {
              const filled = saved.includes(item.id)
              const active = item.id === selected
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelected(item.id)}
                    className={cn(
                      "group relative block w-full rounded-lg border px-4 py-3 text-left transition-colors duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-strong lg:min-h-[92px]",
                      filled ? "border-transparent" : "border-dashed",
                      !filled && (active ? "border-foreground bg-black/[0.05] dark:bg-white/[0.07]" : "border-zinc-400 hover:border-foreground dark:border-zinc-600 dark:hover:border-foreground")
                    )}
                  >
                    {filled && (
                      <motion.span
                        layoutId={`slip-${item.id}`}
                        aria-hidden="true"
                        style={{ borderRadius: SLIP_RADIUS }}
                        className={cn(
                          "absolute -inset-px border bg-background",
                          active ? "border-primary-strong" : "border-border group-hover:border-zinc-400 dark:group-hover:border-zinc-600"
                        )}
                      />
                    )}
                    <span className="relative flex items-center justify-between gap-3">
                      <span className="text-sm font-semibold text-foreground">{item.name}</span>
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        {filled ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-primary-strong" strokeWidth={2.5} aria-hidden="true" />
                            Saved
                          </>
                        ) : (
                          "Empty"
                        )}
                      </span>
                    </span>
                    {filled && (
                      <motion.span
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: 0.3, delay: 0.35 }}
                        className="relative mt-1 hidden font-[family-name:var(--font-crimson)] text-[17px] leading-snug text-foreground sm:block"
                      >
                        {item.kept}
                      </motion.span>
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>

        <div className="flex flex-col bg-background p-5 sm:p-7 lg:p-9">
          <p className="text-xs text-muted-foreground">You ask your agent</p>
          <p className="mt-1.5 max-w-[52ch] text-pretty text-base font-medium leading-snug text-foreground lg:min-h-[44px]">{piece.ask}</p>
          <p className="mt-5 text-xs text-muted-foreground">It reads</p>
          <p className="mt-1.5 text-sm text-foreground">{piece.reads}</p>

          <div className="mt-6 grid min-h-[270px] flex-1 sm:min-h-[230px]">
            {isSaved ? (
              <motion.div
                key={`${selected}-saved`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex flex-col justify-center rounded-lg border border-dashed border-zinc-400 p-6 dark:border-zinc-600"
              >
                <p className="font-display text-lg font-bold tracking-[-0.015em] text-foreground">
                  {next ? "Saved with your application." : "This application is ready for you to review."}
                </p>
                <p className="mt-1.5 max-w-[44ch] text-sm leading-relaxed text-muted-foreground">
                  {next
                    ? "Open ApplyOS to edit it. Your agent can read it when it writes the next piece."
                    : "Your agent did the writing. Submitting it to the employer stays with you."}
                </p>
              </motion.div>
            ) : (
              <div className="relative p-6 sm:p-7">
                <motion.span
                  key={selected}
                  layoutId={`slip-${selected}`}
                  aria-hidden="true"
                  style={{ borderRadius: SLIP_RADIUS }}
                  className="absolute inset-0 border border-border bg-card shadow-[0_18px_40px_-28px_rgba(0,0,0,0.45)]"
                />
                <motion.div
                  key={`${selected}-text`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, ease: EASE }}
                  className="relative"
                >
                  <p className="text-xs text-muted-foreground">
                    {selected === "interview" ? "Feedback on your answer" : "Draft for you to check"}
                  </p>
                  <p className="mt-3 max-w-[48ch] font-[family-name:var(--font-crimson)] text-[20px] leading-[1.45] text-foreground sm:text-[23px]">
                    {piece.draft}
                  </p>
                </motion.div>
              </div>
            )}
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
            <button
              ref={actionRef}
              type="button"
              onClick={act}
              className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-strong active:translate-y-0"
            >
              {!isSaved ? (
                <>
                  <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />
                  Approve and save
                </>
              ) : next ? (
                `Next: ${next.name.toLowerCase()}`
              ) : (
                <>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  Start again
                </>
              )}
            </button>
            <CopyButton
              text={PROMPTS[selected]}
              label={`Copy ${piece.name.toLowerCase()} prompt`}
              className="inline-flex h-11 items-center gap-2 rounded text-sm font-medium text-foreground underline decoration-zinc-400 underline-offset-4 transition-colors duration-200 hover:decoration-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-strong"
            >
              Copy a prompt for your own job
            </CopyButton>
          </div>
          <p role="status" className="sr-only">
            {announcement}
          </p>
        </div>
      </figure>
    </MotionConfig>
  )
}

import Link from "next/link"
import { ArrowRight } from "lucide-react"
import { AgentHandoffDemo } from "@/components/marketing/agent-handoff-demo"
import { Command } from "@/components/marketing/mcp-setup"
import { HOSTED_MCP_URL } from "@/lib/mcp-clients"

export function AgentSection() {
  return (
    <section id="your-agent" className="mx-auto max-w-7xl scroll-mt-20 px-6 pb-24" aria-labelledby="your-agent-title">
      <div className="grid gap-x-10 gap-y-6 lg:grid-cols-12 lg:items-end">
        <h2
          id="your-agent-title"
          className="text-balance font-display text-3xl font-bold tracking-[-0.025em] text-foreground md:text-4xl lg:col-span-6"
        >
          Already have an AI agent? Put it to work here.
        </h2>
        <div className="lg:col-span-6">
          <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
            Add this address to Claude, ChatGPT, Codex, Cursor or another agent, then sign in. They write with their own
            AI, so you can keep going when our shared AI reaches its limit.
          </p>
          <div className="mt-4 max-w-xl">
            <Command text={HOSTED_MCP_URL} label="ApplyOS address for AI agents" />
          </div>
          <Link
            href="/mcp"
            className="group mt-4 inline-flex min-h-8 items-center gap-2 text-[15px] font-semibold text-foreground underline decoration-primary decoration-2 underline-offset-[6px]"
          >
            See the steps for your agent
            <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" aria-hidden="true" />
          </Link>
        </div>
      </div>
      <div className="mt-10">
        <AgentHandoffDemo />
      </div>
    </section>
  )
}

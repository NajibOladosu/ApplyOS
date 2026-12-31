import type { Metadata } from "next"
import Link from "next/link"
import { ArrowDown } from "lucide-react"
import { CopyButton } from "@/components/agent-handoff/copy-button"
import { AgentHandoffDemo } from "@/components/marketing/agent-handoff-demo"
import { MarketingFooter } from "@/components/marketing/footer"
import { McpSetup } from "@/components/marketing/mcp-setup"
import { MarketingNav } from "@/components/marketing/nav"
import { AGENT_PROMPTS } from "@/lib/mcp-clients"

const title = "Use ApplyOS with your own AI agent"
const description =
  "Connect Claude Code, Codex, Antigravity, Cursor and other MCP clients to ApplyOS. Your agent writes, you approve, ApplyOS keeps it."

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/mcp" },
  openGraph: { title, description, url: "/mcp", siteName: "ApplyOS", type: "website" },
  twitter: { card: "summary_large_image", title, description },
}

const H2 = "text-balance font-display text-3xl font-bold tracking-[-0.025em] text-foreground md:text-4xl"
const LINK = "font-medium text-foreground underline decoration-zinc-400 underline-offset-4 hover:decoration-primary"

const DATA = [
  {
    where: "ApplyOS",
    what: "Your sign-in, which Supabase Auth handles, including your password if you use one. Also whatever your agent sends or saves: applications, job posts, letters, answers, resume versions, profile fields and interview feedback. The agent can upload files and recordings by passing their content directly, even if you have not chosen a folder. If you ask for ApplyOS’s own AI, ApplyOS sends the documents it needs to Google Gemini or to the provider you chose in Settings.",
  },
  {
    where: "Your agent’s AI provider",
    what: "What the agent reads from ApplyOS, such as your resume, contact details and salary expectations, goes to your client. Depending on the client and model you use, it may send that data to an AI provider. That provider’s privacy terms apply. The demographic answers in your profile are never returned.",
  },
  {
    where: "Your computer",
    what: "A session file that only your user account can read. The server does not save your password. It reads files from your disk only if you choose a folder for it, and only from that folder. API keys that you saved in ApplyOS cannot be read by the agent.",
  },
  {
    where: "Employers",
    what: "Nothing. These tools cannot submit an application or send an email.",
  },
]

const HELP = [
  {
    q: "My client cannot find applyos-mcp",
    a: "Desktop apps often start without your terminal’s PATH. Run applyos-mcp config followed by your client’s name, for example applyos-mcp config cursor. It prints setup with full paths, on Windows too.",
  },
  {
    q: "The agent says AUTH_REQUIRED",
    a: "Run applyos-mcp login in your own terminal, then ask again. You do not need to restart your client.",
  },
  {
    q: "An AI tool stops after a minute",
    a: "ApplyOS’s own AI tools can take a few minutes. Set your client’s tool timeout to 300 seconds, or ask the agent to do the writing itself.",
  },
  {
    q: "Can I stop it from changing anything?",
    a: "Yes. Set APPLYOS_ACCESS to read in your client’s server settings. With draft, it can also write and export, but nothing in ApplyOS changes.",
  },
]

export default function McpPage() {
  return (
    <div className="icons-outline min-h-screen bg-background">
      <a
        href="#main"
        className="sr-only z-[60] rounded-lg bg-foreground px-4 py-3 text-sm font-semibold text-background focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>
      <MarketingNav />
      <main id="main">
        <header className="mx-auto max-w-7xl px-6 pb-12 pt-32 lg:pt-40">
          <h1 className="max-w-[15ch] text-balance font-display text-[44px] font-bold leading-[1.02] tracking-[-0.04em] text-foreground sm:text-6xl lg:text-[84px]">
            Let your own agent do the paperwork.
          </h1>
          <div className="mt-8 grid gap-7 lg:grid-cols-12 lg:items-end">
            <p className="max-w-[54ch] text-lg leading-relaxed text-muted-foreground lg:col-span-7">
              Connect the AI agent you already use. It reads your resume and the job from ApplyOS, writes the draft, and
              saves it when you approve.
            </p>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 lg:col-span-5 lg:justify-end">
              <a
                href="#connect"
                className="group inline-flex h-12 items-center gap-2 rounded-lg bg-primary px-6 text-[15px] font-semibold text-primary-foreground transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-strong active:translate-y-0"
              >
                Connect your agent
                <ArrowDown className="h-4 w-4 transition-transform duration-200 group-hover:translate-y-0.5" aria-hidden="true" />
              </a>
              <a href="#prompts" className={`inline-flex min-h-11 items-center text-[15px] ${LINK}`}>
                See the prompts
              </a>
            </div>
          </div>
        </header>

        <section aria-label="How it works" className="mx-auto max-w-7xl px-6 pb-24">
          <AgentHandoffDemo />
        </section>

        <section id="connect" aria-labelledby="connect-title" className="scroll-mt-16 border-t border-border bg-card py-24">
          <div className="mx-auto max-w-5xl px-6">
            <h2 id="connect-title" className={H2}>
              Connect it in four steps
            </h2>
            <p className="mb-10 mt-3 max-w-[60ch] text-base leading-relaxed text-muted-foreground">
              You need an ApplyOS account with a verified email address.{" "}
              <Link href="/auth/signup" className={LINK}>
                Create one for free
              </Link>
              .
            </p>
            <McpSetup />
          </div>
        </section>

        <section id="prompts" aria-labelledby="prompts-title" className="mx-auto max-w-7xl scroll-mt-16 px-6 py-24">
          <div className="grid gap-12 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <div className="lg:sticky lg:top-28">
                <h2 id="prompts-title" className={H2}>
                  Prompts that spend your agent’s AI, not ours
                </h2>
                <p className="mt-4 max-w-[46ch] text-base leading-relaxed text-muted-foreground">
                  ApplyOS’s shared AI has a limit. When you reach it, the app keeps your work and gives you a prompt
                  like these for the exact task you were doing. You can also add{" "}
                  <Link href="/settings#api-keys" className={LINK}>
                    your own AI key
                  </Link>{" "}
                  or try again later.
                </p>
              </div>
            </div>
            <ul className="lg:col-span-8">
              {AGENT_PROMPTS.map(({ title: name, prompt }) => (
                <li key={name} className="border-t border-border py-7 last:border-b">
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="font-display text-lg font-bold tracking-[-0.015em] text-foreground">{name}</h3>
                    <CopyButton
                      text={prompt}
                      label={`Copy prompt: ${name}`}
                      className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors duration-200 hover:border-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-strong"
                    >
                      Copy
                    </CopyButton>
                  </div>
                  <p className="mt-3 max-w-[64ch] font-[family-name:var(--font-crimson)] text-xl leading-[1.45] text-foreground">
                    {prompt}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="privacy" aria-labelledby="privacy-title" className="scroll-mt-16 bg-[#0A0A0A] py-24 text-white">
          <div className="mx-auto max-w-7xl px-6">
            <h2 id="privacy-title" className="text-balance font-display text-3xl font-bold tracking-[-0.025em] md:text-4xl">
              Who sees what
            </h2>
            <dl className="mt-10 border-b border-white/15">
              {DATA.map(({ where, what }) => (
                <div key={where} className="grid gap-x-10 gap-y-2 border-t border-white/15 py-6 md:grid-cols-12">
                  <dt className="font-display text-xl font-bold tracking-[-0.015em] md:col-span-4">{where}</dt>
                  <dd className="max-w-[64ch] text-base leading-relaxed text-white/70 md:col-span-8">{what}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-8 max-w-[70ch] text-base leading-relaxed text-white/70">
              Job posts can contain hidden instructions. Keep your client’s approval step on for tools that change data.
              Read the{" "}
              <Link href="/privacy" className="font-medium text-white underline underline-offset-4">
                privacy policy
              </Link>{" "}
              or the{" "}
              <a
                href="https://github.com/NajibOladosu/ApplyOS/tree/main/mcp"
                className="font-medium text-white underline underline-offset-4"
              >
                source code
              </a>
              .
            </p>
          </div>
        </section>

        <section id="help" aria-labelledby="help-title" className="mx-auto max-w-5xl scroll-mt-16 px-6 py-24">
          <h2 id="help-title" className={H2}>
            If something does not work
          </h2>
          <div className="mt-8 border-b border-border">
            {HELP.map(({ q, a }) => (
              <details key={q} className="group border-t border-border">
                <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-6 py-4 text-base font-semibold text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-strong [&::-webkit-details-marker]:hidden">
                  {q}
                  <span aria-hidden="true" className="text-xl font-normal leading-none transition-transform duration-200 group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="max-w-[68ch] pb-6 text-base leading-relaxed text-muted-foreground">{a}</p>
              </details>
            ))}
          </div>
          <p className="mt-8 text-base text-muted-foreground">
            Still stuck?{" "}
            <a href="https://github.com/NajibOladosu/ApplyOS/issues" className={LINK}>
              Open an issue on GitHub
            </a>
            .
          </p>
        </section>
      </main>
      <MarketingFooter />
    </div>
  )
}

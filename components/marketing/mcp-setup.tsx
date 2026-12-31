"use client"

import * as React from "react"
import { ArrowUpRight } from "lucide-react"
import { CopyButton } from "@/components/agent-handoff/copy-button"
import {
  CHECK_PROMPT,
  GOOGLE_LOGIN_COMMAND,
  HOSTED_CLIENTS,
  HOSTED_MCP_URL,
  INSTALL_COMMAND,
  LOGIN_COMMAND,
  MCP_CLIENTS,
  PLUGIN_LOGIN_COMMAND,
  STATUS_COMMAND,
} from "@/lib/mcp-clients"

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-strong"

export function Command({ text, label }: { text: string; label: string }) {
  return (
    <div className="flex items-stretch overflow-hidden rounded-lg bg-[#0A0A0A] text-[#EDEDED] ring-1 ring-inset ring-white/10">
      <pre
        tabIndex={0}
        aria-label={label}
        className="min-w-0 flex-1 overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-6 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      >
        <code>{text}</code>
      </pre>
      <CopyButton
        text={text}
        label={`Copy ${label}`}
        className="flex w-12 shrink-0 items-center justify-center border-l border-white/10 text-[#EDEDED] transition-colors duration-200 hover:bg-primary hover:text-[#0A0A0A] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary [&_.lucide]:!fill-none [&_.lucide]:!stroke-current"
      />
    </div>
  )
}

function Step({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <li className="grid gap-x-8 gap-y-3 border-t border-border py-7 [counter-increment:step] md:grid-cols-[13rem_minmax(0,1fr)]">
      <h3 className="font-display text-lg font-bold tracking-[-0.015em] text-foreground before:mr-2.5 before:font-medium before:text-muted-foreground before:content-[counter(step)]">
        {title}
      </h3>
      <div className="min-w-0 space-y-3 text-[15px] leading-relaxed text-muted-foreground">{children}</div>
    </li>
  )
}

function ClientPicker({ legend, name, options, selected, onSelect }: {
  legend: string
  name: string
  options: Array<{ id: string; name: string }>
  selected: string
  onSelect: (id: string) => void
}) {
  return (
    <fieldset>
      <legend className="text-[15px] font-medium text-foreground">{legend}</legend>
      <div className="mt-4 flex flex-wrap gap-2">
        {options.map((option) => (
          <label key={option.id} className="cursor-pointer">
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={option.id === selected}
              onChange={() => onSelect(option.id)}
              className="peer sr-only"
            />
            <span className="flex h-11 items-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors duration-200 hover:border-foreground peer-checked:border-foreground peer-checked:bg-foreground peer-checked:text-background peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-strong">
              {option.name}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function CheckPrompt() {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-background p-4">
      <p className="font-[family-name:var(--font-crimson)] text-xl leading-snug text-foreground">{CHECK_PROMPT}</p>
      <CopyButton
        text={CHECK_PROMPT}
        label="Copy check prompt"
        className={`-m-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-foreground hover:bg-black/[0.05] dark:hover:bg-white/[0.07] ${FOCUS}`}
      />
    </div>
  )
}

const DISCLOSURE = `w-fit cursor-pointer rounded py-1 font-medium text-foreground underline decoration-zinc-400 underline-offset-4 hover:decoration-primary ${FOCUS}`
const LINK_BUTTON = `group inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground transition-transform duration-200 hover:-translate-y-0.5 active:translate-y-0 ${FOCUS}`

/** The hosted server: nothing to install, and the app opens the ApplyOS sign-in page. */
export function HostedSetup() {
  const [selected, setSelected] = React.useState(HOSTED_CLIENTS[0].id)
  const client = HOSTED_CLIENTS.find((candidate) => candidate.id === selected)!

  return (
    <>
      <ClientPicker legend="Which app do you use?" name="hosted-client" options={HOSTED_CLIENTS} selected={selected} onSelect={setSelected} />
      <ol className="mt-10 border-b border-border [counter-reset:step]">
        <Step title={client.id === "other" ? "Add ApplyOS" : `Add it to ${client.name}`}>
          <p>{client.instruction}</p>
          <Command text={client.command ?? HOSTED_MCP_URL} label={client.command ? `${client.name} command` : "ApplyOS address"} />
          {client.link && (
            <a href={client.link.href} className={LINK_BUTTON}>
              {client.link.label}
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </a>
          )}
          {client.plugin && (
            <details className="group">
              <summary className={DISCLOSURE}>Install it as a {client.name} plugin instead</summary>
              <div className="mt-3 space-y-3">
                <p>The plugin adds the same server and teaches {client.name} when to use it. Use one or the other, so the tools do not appear twice.</p>
                <Command text={client.plugin} label={`${client.name} plugin commands`} />
              </div>
            </details>
          )}
        </Step>
        <Step title="Allow access">
          <p>{client.signIn}</p>
          <p>
            ApplyOS opens in your browser. Sign in, check the name of the app, and choose whether it may read, draft or
            also edit. It never sees your password.
          </p>
        </Step>
        <Step title="Check">
          <p>Start a new conversation and ask:</p>
          <CheckPrompt />
        </Step>
      </ol>
    </>
  )
}

/** The local server from npm, which runs on the user's computer. */
export function McpSetup() {
  const [selected, setSelected] = React.useState(MCP_CLIENTS[0].id)
  const client = MCP_CLIENTS.find((candidate) => candidate.id === selected)!

  return (
    <>
      <ClientPicker legend="Which agent do you use?" name="mcp-client" options={MCP_CLIENTS} selected={selected} onSelect={setSelected} />

      <ol className="mt-10 border-b border-border [counter-reset:step]">
        <Step title="Install">
          <p>You need Node.js 20 or newer.</p>
          <Command text={INSTALL_COMMAND} label="install command" />
        </Step>
        <Step title="Sign in">
          <p>Run this yourself, in your own terminal. Your agent never sees your password.</p>
          <Command text={LOGIN_COMMAND} label="sign-in command" />
          <p>If you use Google to sign in to ApplyOS:</p>
          <Command text={GOOGLE_LOGIN_COMMAND} label="Google sign-in command" />
        </Step>
        <Step title={client.id === "other" ? "Connect your client" : `Connect ${client.name}`}>
          <p>{client.instruction}</p>
          {client.installLink && (
            <a
              href={client.installLink}
              className={LINK_BUTTON}
            >
              Add to {client.name}
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </a>
          )}
          <Command text={client.command} label={`${client.name} command`} />
          {client.note && <p>{client.note}</p>}
          {client.plugin && (
            <details className="group">
              <summary className={DISCLOSURE}>
                Install it as a {client.name} plugin instead
              </summary>
              <div className="mt-3 space-y-3">
                <p>The plugin replaces the install and connect steps. Use one or the other, so the tools do not appear twice.</p>
                <Command text={client.plugin} label={`${client.name} plugin commands`} />
                <p>Then sign in:</p>
                <Command text={PLUGIN_LOGIN_COMMAND} label="plugin sign-in command" />
              </div>
            </details>
          )}
        </Step>
        <Step title="Check">
          <p>This shows your account and access level.</p>
          <Command text={STATUS_COMMAND} label="status command" />
          <p>Then start a new conversation with your agent and ask:</p>
          <CheckPrompt />
        </Step>
      </ol>
    </>
  )
}

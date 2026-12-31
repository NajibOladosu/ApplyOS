'use client'

import { useState } from 'react'
import { Check, Loader2, Monitor, ShieldCheck } from 'lucide-react'
import { createClient } from '@/shared/db/supabase/client'
import { ACCESS_COPY } from '@/lib/mcp/access-copy'
import type { Destination } from '@/lib/mcp/redirects'
import type { AccessLevel } from '@/lib/mcp/scopes'
import { cn } from '@/shared/lib/utils'

export interface ConsentDetails {
  request: string
  token: string
  appName: string
  destination: Destination
  email: string
  /** What the app asked for and everything below it. */
  levels: AccessLevel[]
}

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card'

export function ConsentForm({ request, token, appName, destination, email, levels }: ConsentDetails) {
  const [access, setAccess] = useState<AccessLevel>(levels[levels.length - 1])
  const [busy, setBusy] = useState<'allow' | 'cancel' | 'switch' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [finished, setFinished] = useState<{ allowed: boolean; url: string } | null>(null)

  async function answer(allow: boolean) {
    setBusy(allow ? 'allow' : 'cancel')
    setError(null)
    try {
      const response = await fetch('/oauth/decision', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request, token, allow, access }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok || typeof body?.redirectTo !== 'string') throw new Error(body?.error)
      setFinished({ allowed: allow, url: body.redirectTo })
      // The server only returns addresses that this app registered and ApplyOS allows.
      window.location.assign(body.redirectTo)
    } catch (failure) {
      setError((failure instanceof Error && failure.message) || 'ApplyOS could not be reached. Check your connection and try again.')
      setBusy(null)
    }
  }

  async function switchAccount() {
    setBusy('switch')
    await createClient().auth.signOut({ scope: 'local' }).catch(() => {})
    window.location.assign(`/auth/login?returnTo=${encodeURIComponent(`/oauth/consent?r=${request}`)}`)
  }

  if (finished) {
    return (
      <div className="p-6 sm:p-8" role="status">
        <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-primary">
          <Check aria-hidden className="h-5 w-5 text-primary-strong dark:text-primary" strokeWidth={2.5} />
        </span>
        <h1 className="mt-5 break-words font-display text-[22px] font-bold leading-tight tracking-[-0.02em] text-foreground">
          {finished.allowed ? `Returning you to ${appName}` : 'Nothing was shared'}
        </h1>
        <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
          {finished.allowed
            ? 'The app finishes connecting by itself. You can close this tab once it does.'
            : `${appName} was not connected. You can close this tab.`}
        </p>
        <a
          href={finished.url}
          className={cn('mt-5 inline-block rounded text-sm font-medium text-foreground underline underline-offset-4 hover:text-primary-strong dark:hover:text-primary', FOCUS)}
        >
          Still here? Return to the app
        </a>
      </div>
    )
  }

  return (
    <form onSubmit={(event) => { event.preventDefault(); void answer(true) }}>
      <div className="p-6 pb-5 sm:p-8 sm:pb-6">
        <h1 className="break-words font-display text-2xl font-bold leading-tight tracking-[-0.02em] text-foreground">
          Connect {appName} to ApplyOS?
        </h1>
        <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">
          {destination.local
            ? 'The app chose this name itself.'
            : <>The app chose this name itself. You return to <strong className="font-semibold text-foreground">{destination.host}</strong>, which belongs to {destination.app}.</>}
        </p>

        {destination.local && (
          <div className="mt-4 flex gap-3 rounded-lg border border-amber-600/30 bg-amber-500/10 p-3.5 text-sm leading-relaxed text-foreground">
            <Monitor aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <p>
              This goes to a program on this computer (<strong className="font-semibold">{destination.host}</strong>), and ApplyOS cannot check which one. Continue only if you just started connecting from it yourself.
            </p>
          </div>
        )}

        <fieldset className="mt-6" disabled={busy !== null}>
          <legend className="text-sm font-semibold text-foreground">What it may do</legend>
          <div className="mt-2.5 space-y-2">
            {levels.map((level) => (
              <label
                key={level}
                className={cn(
                  'group flex cursor-pointer gap-3 rounded-xl border p-3.5 transition-colors duration-200',
                  'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-card',
                  access === level ? 'border-primary bg-[color-mix(in_srgb,var(--primary)_7%,transparent)]' : 'border-border hover:border-primary',
                )}
              >
                <input
                  type="radio" name="access" value={level} checked={access === level} onChange={() => setAccess(level)}
                  aria-describedby={`access-${level}`} className="peer sr-only"
                />
                <span
                  aria-hidden
                  className={cn(
                    'mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 transition-colors duration-200',
                    access === level ? 'border-primary-strong dark:border-primary' : 'border-muted-foreground group-hover:border-primary',
                  )}
                >
                  <span className={cn(
                    'h-2 w-2 rounded-full bg-primary-strong transition-transform duration-200 motion-reduce:transition-none dark:bg-primary',
                    access === level ? 'scale-100' : 'scale-0',
                  )} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-medium leading-snug text-foreground">{ACCESS_COPY[level].label}</span>
                  <span id={`access-${level}`} className="mt-0.5 block text-sm leading-relaxed text-muted-foreground">{ACCESS_COPY[level].text}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="mt-5 flex gap-3 text-sm leading-relaxed text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary-strong dark:text-primary" />
          <p>It never receives your password, sign-in session or saved AI keys. What it reads is handled under its own privacy policy.</p>
        </div>
      </div>

      <div className="border-t border-border px-6 py-5 sm:px-8">
        {error && <p role="alert" className="mb-4 rounded-lg border border-destructive p-3 text-sm text-destructive">{error}</p>}
        <div className="flex flex-col gap-2.5 sm:flex-row-reverse">
          <button
            type="submit" disabled={busy !== null}
            className={cn('inline-flex h-11 w-full shrink-0 items-center sm:w-auto sm:flex-1 justify-center gap-2 rounded-lg bg-primary px-5 text-[15px] font-semibold text-primary-foreground shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 disabled:pointer-events-none disabled:opacity-60 motion-reduce:hover:translate-y-0', FOCUS)}
          >
            {busy === 'allow' && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
            {busy === 'allow' ? 'Connecting' : 'Allow'}
          </button>
          <button
            type="button" disabled={busy !== null} onClick={() => void answer(false)}
            className={cn('inline-flex h-11 w-full shrink-0 items-center sm:w-auto sm:flex-1 justify-center rounded-lg border border-border bg-card px-5 text-[15px] font-medium text-foreground transition-all duration-200 hover:-translate-y-0.5 hover:border-muted-foreground active:translate-y-0 disabled:pointer-events-none disabled:opacity-60 motion-reduce:hover:translate-y-0', FOCUS)}
          >
            Cancel
          </button>
        </div>
        <p className="mt-4 text-[13px] leading-relaxed text-muted-foreground">
          Signed in as <span className="break-all font-medium text-foreground">{email}</span>.{' '}
          <button
            type="button" disabled={busy !== null} onClick={() => void switchAccount()}
            className={cn('rounded py-1 font-medium text-foreground underline underline-offset-4 hover:text-primary-strong dark:hover:text-primary', FOCUS)}
          >
            Use another account
          </button>
        </p>
        <p className="text-[13px] leading-relaxed text-muted-foreground">You can disconnect it at any time in ApplyOS Settings.</p>
      </div>
    </form>
  )
}

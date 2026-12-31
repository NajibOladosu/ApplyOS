import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import Image from 'next/image'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { consentToken, isRequestId, openRequest, requestCookie } from '@/lib/mcp/authorization'
import { logFailure } from '@/lib/mcp/http'
import { describeRedirect } from '@/lib/mcp/redirects'
import { ACCESS_ORDER, covers } from '@/lib/mcp/scopes'
import { findClient } from '@/lib/mcp/store'
import { createClient } from '@/shared/db/supabase/server'
import { ConsentForm, type ConsentDetails } from './consent-form'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Connect an app',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

const PROBLEMS = {
  client: {
    title: 'ApplyOS does not know this app',
    text: 'Its registration may have expired after a long time without use. Remove ApplyOS from the app, add it again and connect.',
  },
  redirect: {
    title: 'This app cannot be connected',
    text: 'It asked ApplyOS to send you to an address it did not register. Nothing was shared. Update the app, or contact whoever makes it.',
  },
  request: {
    title: 'This request is incomplete',
    text: 'The app sent a request that ApplyOS could not read. Nothing was shared. Go back to the app and connect again.',
  },
  expired: {
    title: 'This request has expired',
    text: 'Requests last 30 minutes and work once, in the browser where they started. Go back to the app and connect again.',
  },
  server: {
    title: 'ApplyOS could not open this request',
    text: 'Something went wrong on our side. Wait a moment, then go back to the app and connect again.',
  },
  email: {
    title: 'Verify your email first',
    text: 'Open the link in the verification email from ApplyOS. Then go back to the app and connect again.',
  },
} as const
type Problem = keyof typeof PROBLEMS

async function load(id: string | undefined, problem: string | undefined): Promise<ConsentDetails | Problem> {
  if (problem) return Object.hasOwn(PROBLEMS, problem) ? (problem as Problem) : 'request'
  if (!isRequestId(id)) return 'expired'
  const request = openRequest(id, (await cookies()).get(requestCookie(id))?.value)
  if (!request) return 'expired'

  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) redirect(`/auth/login?returnTo=${encodeURIComponent(`/oauth/consent?r=${id}`)}`)
  if (!user.email_confirmed_at) return 'email'

  try {
    const client = await findClient(request.clientId)
    const destination = describeRedirect(request.redirectUri)
    if (!client || !destination) return 'client'
    return {
      request: id, token: consentToken(id, user.id), appName: client.name, destination,
      email: user.email ?? 'your account', levels: ACCESS_ORDER.filter((level) => covers(request.access, level)),
    }
  } catch (error) {
    logFailure('consent page', error)
    return 'server'
  }
}

type Search = Promise<Record<string, string | string[] | undefined>>

export default async function ConsentPage({ searchParams }: { searchParams: Search }) {
  const { r, problem } = await searchParams
  const single = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined)
  const details = await load(single(r), single(problem))

  return (
    <main className="icons-outline flex min-h-screen flex-col items-center px-4 py-8 sm:justify-center sm:py-12">
      <Link
        href="/"
        aria-label="ApplyOS home"
        className="flex items-center gap-2.5 rounded-lg px-2 py-1 transition-opacity hover:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Image src="/ApplyOS%20Logo.webp" alt="" width={1073} height={1000} className="h-7 w-auto" />
        <span className="font-display text-lg font-bold tracking-tight text-foreground">
          <span className="text-primary-strong dark:text-primary">Apply</span>OS
        </span>
      </Link>

      <div className="mt-6 w-full max-w-[480px] overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        {typeof details === 'string' ? (
          <div className="p-6 sm:p-8">
            <h1 className="font-display text-[22px] font-bold leading-tight tracking-[-0.02em] text-foreground">
              {PROBLEMS[details].title}
            </h1>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{PROBLEMS[details].text}</p>
            <Link
              href="/mcp"
              className="mt-6 inline-flex h-11 items-center rounded-lg border border-border bg-card px-5 text-[15px] font-medium text-foreground transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              See how to connect
            </Link>
          </div>
        ) : (
          <ConsentForm {...details} />
        )}
      </div>

      <p className="mt-5 max-w-[480px] text-center text-[13px] leading-relaxed text-muted-foreground">
        Read how connected apps use your data in the{' '}
        <Link href="/privacy" className="font-medium text-foreground underline underline-offset-4 hover:text-primary-strong dark:hover:text-primary">
          privacy policy
        </Link>
        .
      </p>
    </main>
  )
}

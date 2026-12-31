import { AgentHandoffHost } from "@/components/agent-handoff/agent-handoff-host"
import type { Metadata } from "next"
import localFont from "next/font/local"
import { headers } from "next/headers"
import "./globals.css"
import { AuthProvider } from "@/contexts/AuthContext"
import { ThemeProvider } from "@/components/theme-provider"
import { ToastProvider } from "@/shared/ui/use-toast"
import { AnalyticsGate } from "@/components/analytics-gate"

// Fonts are self-hosted (woff2 committed under app/fonts). The previous
// next/font/google + CSS @import approach silently produced fallback system
// fonts: the @import was blocked by our own CSP (style-src/font-src), so every
// font-display heading rendered in system-ui. Self-hosting also removes a
// render-blocking third-party request.
const manrope = localFont({
  src: "./fonts/manrope-latin.woff2",
  weight: "200 800",
  display: "swap",
  variable: "--font-sans",
})

const spaceGrotesk = localFont({
  src: "./fonts/space-grotesk-latin.woff2",
  weight: "300 700",
  display: "swap",
  variable: "--font-display-face",
})

const crimsonText = localFont({
  src: [
    { path: "./fonts/crimson-400.woff2", weight: "400" },
    { path: "./fonts/crimson-600.woff2", weight: "600" },
    { path: "./fonts/crimson-700.woff2", weight: "700" },
  ],
  display: "swap",
  variable: "--font-crimson",
})

export const metadata: Metadata = {
  metadataBase: new URL('https://www.applyos.io'),
  title: {
    default: 'ApplyOS | The AI Operating System for Your Job Search',
    template: '%s | ApplyOS',
  },
  description: 'Stop juggling spreadsheets. ApplyOS extracts job questions, auto-fills applications with AI, and tracks your status in one command center.',
  icons: {
    icon: "/favicon.webp",
    shortcut: "/favicon.webp",
    apple: "/apple-icon?v=1",
  },
  openGraph: {
    title: 'ApplyOS | Automate Your Job Search',
    description: 'Auto-fill applications 10x faster with AI.',
    url: 'https://www.applyos.io',
    siteName: 'ApplyOS',
    locale: 'en_US',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ApplyOS | The AI Job Search OS',
    description: 'Auto-fill applications and track status in one place.',
    creator: '@applyos',
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const nonce = (await headers()).get('x-nonce') ?? undefined
  return (
    <html lang="en" suppressHydrationWarning>
      <head>{nonce ? <meta name="csp-nonce" content={nonce} /> : null}</head>
      <body
        className={`${manrope.variable} ${spaceGrotesk.variable} ${crimsonText.variable} font-sans antialiased`}
        suppressHydrationWarning
      >
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <AuthProvider>
            <ToastProvider>
              {children}
              <AgentHandoffHost />
            </ToastProvider>
          </AuthProvider>
        </ThemeProvider>
        <AnalyticsGate />
      </body>
    </html>
  )
}

'use client'

import { useEffect, useState } from 'react'
import { ACCESS_COPY } from '@/lib/mcp/access-copy'
import type { AccessLevel } from '@/lib/mcp/scopes'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

interface Connection { id: string; name: string; access: AccessLevel; connectedAt: string; lastUsedAt: string }

const FAILED = 'Could not load connected apps. Please try again.'
const day = (value: string) => new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

async function request(init: RequestInit): Promise<Connection[]> {
  const response = await fetch('/api/mcp/connections', { cache: 'no-store', ...init })
  const body = await response.json().catch(() => null)
  if (!response.ok || !Array.isArray(body?.connections)) throw new Error(body?.error || FAILED)
  return body.connections
}

export function ConnectedApps() {
  const [connections, setConnections] = useState<Connection[] | null>(null)
  const [selected, setSelected] = useState<Connection | null>(null)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    request({})
      .then((list) => { if (active) setConnections(list) })
      .catch((error: Error) => { if (active) setMessage({ text: error.message, error: true }) })
    return () => { active = false }
  }, [attempt])

  async function disconnect(connection: Connection) {
    try {
      setConnections(await request({
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: connection.id }),
      }))
      setMessage({ text: `${connection.name} was disconnected.`, error: false })
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : FAILED, error: true })
    }
    setSelected(null)
  }

  return (
    <div className="divide-y divide-border">
      {message && (
        <div role={message.error ? 'alert' : 'status'} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs">
          <span className={message.error ? 'text-destructive' : 'text-primary-strong dark:text-primary'}>{message.text}</span>
          {message.error && !connections && (
            <Button variant="outline" size="sm" onClick={() => { setMessage(null); setAttempt((count) => count + 1) }}>Retry</Button>
          )}
        </div>
      )}
      {!connections && !message && <p className="px-5 py-3.5 text-xs text-muted-foreground">Loading connected apps</p>}
      {connections?.length === 0 && (
        <p className="px-5 py-3.5 text-xs text-muted-foreground">No apps are connected. Apps that you approve on the ApplyOS sign-in page appear here.</p>
      )}
      {connections?.map((connection) => (
        <div key={connection.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
          <div className="min-w-0 flex-1 basis-56">
            <p className="break-words text-[13.5px] font-medium text-foreground">{connection.name}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {ACCESS_COPY[connection.access].label} · Connected {day(connection.connectedAt)} · Last used {day(connection.lastUsedAt)}
            </p>
          </div>
          <Button variant="outline" size="sm" aria-label={`Disconnect ${connection.name}`} onClick={() => setSelected(connection)}>Disconnect</Button>
        </div>
      ))}
      <ConfirmDialog
        open={selected !== null}
        title={`Disconnect ${selected?.name ?? 'this app'}?`}
        description="It loses access to your ApplyOS account right away. Your data stays as it is, and you can connect the app again later."
        confirmLabel="Disconnect"
        variant="destructive"
        onConfirm={() => (selected ? disconnect(selected) : undefined)}
        onCancel={() => setSelected(null)}
      />
    </div>
  )
}

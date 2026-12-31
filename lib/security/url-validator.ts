import 'server-only'
import { lookup as dnsLookup } from 'node:dns/promises'
import { lookup as dnsLookupCallback, type LookupAddress } from 'node:dns'
import { BlockList, isIP } from 'node:net'
import http from 'node:http'
import https from 'node:https'

// Every non-public range: loopback, private, link-local (incl. cloud metadata),
// CGNAT, benchmarking, documentation, multicast, reserved and broadcast.
const blocked = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [
  ['::', 128], ['::1', 128], ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10],
  ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(net, prefix, 'ipv6')

/** IPv4-mapped IPv6 (`::ffff:a.b.c.d` or `::ffff:7f00:1`) → the embedded IPv4, else null. */
function mappedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase()
  if (!lower.startsWith('::ffff:')) return null
  const rest = lower.slice('::ffff:'.length)
  if (isIP(rest) === 4) return rest
  const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest)
  if (!m) return null
  const hi = parseInt(m[1], 16)
  const lo = parseInt(m[2], 16)
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
}

export function isBlockedAddress(ip: string): boolean {
  const version = isIP(ip)
  if (version === 4) return blocked.check(ip, 'ipv4')
  if (version === 6) {
    const v4 = mappedIpv4(ip)
    if (v4) return blocked.check(v4, 'ipv4')
    return blocked.check(ip, 'ipv6')
  }
  return true
}

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

function isBlockedHostname(host: string): boolean {
  const lower = host.toLowerCase().replace(/\.$/, '')
  return (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  )
}

export function parseHttpUrl(input: string): URL | null {
  try {
    const u = new URL(input)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return u
  } catch {
    return null
  }
}

export async function isPublicHttpUrl(input: string): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  const u = parseHttpUrl(input)
  if (!u) return { ok: false, reason: 'Invalid URL or unsupported protocol' }
  if (u.username || u.password) return { ok: false, reason: 'Credentials in URL are not allowed' }

  const host = stripBrackets(u.hostname)
  if (!host) return { ok: false, reason: 'Missing host' }
  if (isBlockedHostname(host)) return { ok: false, reason: 'Internal host blocked' }

  if (isIP(host)) {
    if (isBlockedAddress(host)) return { ok: false, reason: 'Private/reserved address blocked' }
    return { ok: true, url: u }
  }

  try {
    const records = await dnsLookup(host, { all: true, verbatim: true })
    if (records.length === 0) return { ok: false, reason: 'DNS lookup failed' }
    for (const r of records) {
      if (isBlockedAddress(r.address)) return { ok: false, reason: 'Host resolves to a private/reserved address' }
    }
  } catch {
    return { ok: false, reason: 'DNS lookup failed' }
  }

  return { ok: true, url: u }
}

/**
 * DNS lookup used for the actual connection. Validating a hostname and then letting
 * fetch() resolve it again leaves a DNS-rebinding window; this re-checks every
 * address at connect time so the socket can only ever reach a public IP.
 */
const guardedLookup: typeof dnsLookupCallback = ((
  hostname: string,
  options: unknown,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
) => {
  const opts = (typeof options === 'object' && options !== null ? options : {}) as { all?: boolean }
  dnsLookupCallback(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, '')
    const list = addresses as LookupAddress[]
    if (list.length === 0 || list.some(a => isBlockedAddress(a.address))) {
      const error: NodeJS.ErrnoException = new Error(`Blocked address for ${hostname}`)
      error.code = 'EBLOCKED'
      return callback(error, '')
    }
    if (opts.all) return callback(null, list)
    callback(null, list[0].address, list[0].family)
  })
}) as typeof dnsLookupCallback

export interface PublicFetchResult {
  status: number
  contentType: string
  body: string
}

/**
 * GET a user-supplied public URL with SSRF protection enforced at connect time.
 * Redirects are not followed (a 3xx is returned as-is), and the body is capped.
 */
export async function fetchPublicUrl(
  input: string,
  { timeoutMs = 10_000, maxBytes = 5 * 1024 * 1024, headers = {} as Record<string, string> } = {},
): Promise<PublicFetchResult> {
  const check = await isPublicHttpUrl(input)
  if (!check.ok) throw new Error(`Blocked URL: ${check.reason}`)
  const url = check.url
  const client = url.protocol === 'https:' ? https : http

  return new Promise<PublicFetchResult>((resolve, reject) => {
    const req = client.request(
      url,
      { method: 'GET', headers, lookup: guardedLookup, timeout: timeoutMs },
      res => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) {
            req.destroy(new Error('Response too large'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            contentType: String(res.headers['content-type'] ?? ''),
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
        res.on('error', reject)
      },
    )
    const deadline = setTimeout(() => req.destroy(new Error('Request timed out')), timeoutMs)
    req.on('close', () => clearTimeout(deadline))
    req.on('timeout', () => req.destroy(new Error('Request timed out')))
    req.on('error', reject)
    req.end()
  })
}

function supabaseStorageHost(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!raw) return null
  try {
    return new URL(raw).host.toLowerCase()
  } catch {
    return null
  }
}

export function isOwnedStorageUrl(input: string): boolean {
  const u = parseHttpUrl(input)
  if (!u) return false
  const expected = supabaseStorageHost()
  if (!expected) return false
  if (u.host.toLowerCase() !== expected) return false
  return u.pathname.startsWith('/storage/v1/object/')
}

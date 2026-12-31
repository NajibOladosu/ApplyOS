/**
 * Accepts only a path on this site and returns it in normalized form, or null.
 * Parsing it the way a browser would catches variants of "//evil.example",
 * such as "/\evil.example" or "/<tab>/evil.example".
 */
export function safeReturnTo(value: string | null | undefined): string | null {
  if (!value?.startsWith('/')) return null
  const base = 'https://same-site.invalid'
  try {
    const url = new URL(value, base)
    const path = url.pathname + url.search + url.hash
    return url.origin === base && !path.startsWith('//') ? path : null
  } catch {
    return null
  }
}

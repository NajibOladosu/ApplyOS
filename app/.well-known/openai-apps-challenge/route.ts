export const dynamic = 'force-static'

/** Proves to the OpenAI plugin directory that we control this domain. The token is public by design. */
export function GET() {
  return new Response('WC1Ni54bWecXGAw6goKrGfja_uYWQFiVz6H5ujdI2mE', {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

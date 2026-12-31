/** The Live API closed the connection because the key's quota is used up. */
export class LiveQuotaError extends Error {
  constructor(reason: string) {
    super(`Quota exceeded: ${reason}`)
    this.name = 'LiveQuotaError'
  }
}

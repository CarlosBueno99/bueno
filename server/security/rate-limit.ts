/**
 * In-memory fixed-window limiter. State is per process, so on serverless hosts
 * each instance enforces its own bound; this caps cost, it is not a quota.
 */
export class FixedWindowLimiter {
  private window = -1
  private counts = new Map<string, number>()
  constructor(
    private limit: number,
    private windowMs: number,
    private now: () => number = Date.now,
  ) {}
  allow(key: string) {
    const window = Math.floor(this.now() / this.windowMs)
    if (window !== this.window) {
      // Dropping the previous window keeps memory bounded by one window's keys.
      this.window = window
      this.counts.clear()
    }
    const count = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, count)
    return count <= this.limit
  }
}

// Behind one platform proxy (Railway, Vercel), x-real-ip or the last
// x-forwarded-for hop is set by the proxy rather than by the client.
export function clientAddress(header: (name: string) => string | undefined) {
  const forwarded = header('x-forwarded-for')?.split(',').at(-1)?.trim()
  return header('x-real-ip')?.trim() || forwarded || 'unknown'
}

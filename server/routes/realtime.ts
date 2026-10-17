import { createRealtime } from '@neon/realtime/server'
import type { SealedLiveQuery } from '@neon/realtime/client'
import { HTTPException } from 'hono/http-exception'
import type { App, Dependencies } from '../app'
import { liveQuery } from '../realtime/queries'
import { FixedWindowLimiter, clientAddress } from '../security/rate-limit'

// Capability requests per minute. A signed-in tab renews each watched resource
// about once a minute; anonymous visitors only watch the public resources.
export const LIVE_LIMITS = { user: 120, anonymous: 30 }
// Anonymous queries are identical for every visitor, so one capability is
// shared until it has less than this left (the SDK renews 10s before expiry).
const PUBLIC_REUSE_MS = 30_000
// An active-session result is reused briefly so renewals do not each call
// Clerk; inactive results are never cached.
export const SESSION_CHECK_MS = 10_000

export function registerRealtimeRoutes(app: App, deps: Dependencies) {
  const { config } = deps
  const issuer = config.neonRealtimeSecret && config.neonRealtimeDatabase
    ? createRealtime({ secret: config.neonRealtimeSecret, db: config.neonRealtimeDatabase }) : null
  const limiters = {
    user: new FixedWindowLimiter(LIVE_LIMITS.user, 60_000),
    anonymous: new FixedWindowLimiter(LIVE_LIMITS.anonymous, 60_000),
  }
  const publicCapabilities = new Map<string, SealedLiveQuery<unknown>>()
  const activeSessions = new Map<string, number>()
  const sessionActive = async (subject: string, sessionId: string) => {
    const key = `${subject}\u0000${sessionId}`, now = Date.now()
    if ((activeSessions.get(key) ?? 0) > now) return true
    if (!deps.verifySession || !await deps.verifySession(subject, sessionId)) {
      activeSessions.delete(key)
      return false
    }
    if (activeSessions.size > 1000)
      for (const [entry, expires] of activeSessions) if (expires <= now) activeSessions.delete(entry)
    activeSessions.set(key, now + SESSION_CHECK_MS)
    return true
  }
  const publicCapability = async (name: string, query: ReturnType<typeof liveQuery>) => {
    const cached = publicCapabilities.get(name)
    if (cached && cached.expiresAt - Date.now() > PUBLIC_REUSE_MS) return cached
    const sealed = await issuer!.seal({ query })
    publicCapabilities.set(name, sealed)
    return sealed
  }
  // GET remains available during migration maintenance mode: minting a read-only
  // capability does not write data. Capabilities are never logged; only the
  // shared anonymous capability is held, in process memory.
  app.get('/api/live/:resource', async c => {
    if (!issuer || !config.neonRealtimeUrl)
      throw new HTTPException(503, { message: 'Neon Realtime is not configured' })
    if ([...new URL(c.req.url).searchParams].length)
      throw new HTTPException(422, { message: 'Live query parameters are server-controlled' })
    const name = c.req.param('resource'), identity = c.get('identity'), actor = c.get('user')
    const allowed = identity
      ? limiters.user.allow(identity.subject)
      : limiters.anonymous.allow(clientAddress(header => c.req.header(header)))
    if (!allowed) throw new HTTPException(429, { message: 'Too many live query requests' })
    if (identity && !await sessionActive(identity.subject, identity.sessionId))
      throw new HTTPException(401, { message: 'Session is no longer active' })
    const query = liveQuery(name, identity, actor, config.ownerClerkId)
    return c.json({
      url: config.neonRealtimeUrl,
      query: identity ? await issuer.seal({ query }) : await publicCapability(name, query),
    })
  })
}

import { createRealtime } from '@neon/realtime/server'
import { HTTPException } from 'hono/http-exception'
import type { App, Dependencies } from '../app'
import { liveQuery } from '../realtime/queries'

export function registerRealtimeRoutes(app: App, deps: Dependencies) {
  const { config } = deps
  const issuer = config.realtimeProvider === 'neon' && config.neonRealtimeSecret && config.neonRealtimeDatabase
    ? createRealtime({ secret: config.neonRealtimeSecret, db: config.neonRealtimeDatabase }) : null
  // GET remains available during migration maintenance mode: minting a read-only
  // capability does not write data. Capabilities are never cached or logged.
  app.get('/api/live/:resource', async c => {
    if (config.realtimeProvider !== 'neon' || !issuer || !config.neonRealtimeUrl)
      throw new HTTPException(503, { message: 'Neon Realtime is not configured' })
    if ([...new URL(c.req.url).searchParams].length)
      throw new HTTPException(422, { message: 'Live query parameters are server-controlled' })
    const name = c.req.param('resource'), identity = c.get('identity'), actor = c.get('user')
    if (identity && (!deps.verifySession || !await deps.verifySession(identity.subject, identity.sessionId)))
      throw new HTTPException(401, { message: 'Session is no longer active' })
    const query = liveQuery(name, identity, actor, config.ownerClerkId)
    return c.json({ url: config.neonRealtimeUrl, query: await issuer.seal({ query }) })
  })
}

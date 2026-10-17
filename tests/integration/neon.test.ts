import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { createRealtimeClient, QueryRefreshController, type RealtimeClient, type MaterializedLiveQuerySubscription } from '@neon/realtime/client'
import { createApp } from '../../server/app'
import { testConfig } from '../fixtures'
import * as schema from '../../server/db/schema'
import { liveResult } from '../../shared/live-results'
import { liveQuery } from '../../server/realtime/queries'

const enabled = process.env.TEST_NEON_REALTIME_URL && process.env.TEST_NEON_REALTIME_SECRET && process.env.TEST_NEON_DATABASE_URL
const suite = enabled ? describe : describe.skip
suite('real isolated Neon live SQL → sealed Hono capabilities → two SDK clients', () => {
  const pool = new Pool({ connectionString: process.env.TEST_NEON_DATABASE_URL, connectionTimeoutMillis: 10000 })
  const db = drizzle(pool, { schema })
  const prefix = `user_neon_${randomUUID().replaceAll('-', '')}`
  const clients: RealtimeClient[] = [], controllers: QueryRefreshController<any>[] = []
  let owner: typeof schema.users.$inferSelect, editor: typeof schema.users.$inferSelect, viewer: typeof schema.users.$inferSelect
  let app: ReturnType<typeof createApp>
  const activeSessions = new Set<string>()
  beforeAll(async () => {
    // Host guard prevents accidentally pointing mutation tests at imported data.
    if (new URL(process.env.TEST_NEON_DATABASE_URL!).hostname !== 'ep-late-star-b7836dbb.c-13.us-east-1.aws.neon.tech')
      throw new Error('Use only the original isolated synthetic branch')
    ;[owner, editor, viewer] = await db.insert(schema.users).values([
      { clerkUserId: `${prefix}_owner`, role: 'owner' },
      { clerkUserId: `${prefix}_editor`, role: 'editor' },
      { clerkUserId: `${prefix}_viewer`, role: 'viewer' },
    ]).returning()
    for (const actor of [owner, editor, viewer]) activeSessions.add(actor.clerkUserId)
    app = createApp({ db, config: { ...testConfig, ownerClerkId: owner.clerkUserId, realtimeProvider: 'neon', neonRealtimeUrl: process.env.TEST_NEON_REALTIME_URL, neonRealtimeSecret: process.env.TEST_NEON_REALTIME_SECRET, neonRealtimeDatabase: 'neondb' },
      authenticate: async req => {
        const subject = req.headers.get('authorization')?.replace('Bearer ', '')
        return subject && activeSessions.has(subject) ? { subject, sessionId: subject } : null
      }, verifySession: async subject => activeSessions.has(subject),
    })
  })
  afterAll(async () => {
    for (const controller of controllers) controller.stop()
    for (const client of clients) client.close()
    if (owner && editor && viewer) {
      const ids = [owner.id, editor.id, viewer.id]
      await db.delete(schema.notes).where(inArray(schema.notes.userId, ids))
      await db.delete(schema.users).where(inArray(schema.users.id, ids))
    }
    await pool.end()
  })
  async function seal(resource: string, subject?: string) {
    const response = await app.request(`/api/live/${resource}`, { headers: subject ? { authorization: `Bearer ${subject}` } : {} })
    expect(response.status).toBe(200)
    return response.json()
  }
  async function connect(resource: string, subject?: string) {
    const { url, query } = await seal(resource, subject)
    const client = createRealtimeClient({ url, logLevel: 'silent' }); clients.push(client)
    const subscription: MaterializedLiveQuerySubscription<Record<string, any>> = client.subscribe(query)
    const refresh = new QueryRefreshController<Record<string, any>>({ query, subscription, refreshQuery: async () => (await seal(resource, subject)).query, renewSubscription: next => subscription.renew(next), onRefreshExhausted: () => {} })
    controllers.push(refresh); refresh.start()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Realtime timed out: ${resource}`)), 45000)
      const stop = subscription.onStateChange(state => {
        if (state.status === 'live') { clearTimeout(timer); stop(); resolve() }
        if (state.status === 'error') { clearTimeout(timer); stop(); reject(new Error(`Realtime failed for ${resource}: ${state.error.code}`)) }
      })
    })
    return { subscription, client, refresh, query }
  }
  it('accepts every full-result query on Neons live SQL engine', async () => {
    // PostgreSQL execution alone is insufficient: exercise real live-query plans.
    for (const name of ['me', 'dashboard', 'notes', 'settings', 'locations-self', 'locations-owner', 'matches', 'jobs', 'admin-users']) {
      const live = await connect(name, owner.clerkUserId)
      const query = liveQuery(name, { subject: owner.clerkUserId, sessionId: 'test' }, owner, owner.clerkUserId)
      const expected = await pool.query(query.sql, query.parameters.map(p => p.value))
      expect(liveResult(name, live.subscription.getSnapshot().data ?? []), name).toEqual(liveResult(name, expected.rows))
      live.refresh.stop(); live.client.close()
      console.info(JSON.stringify({ event: 'neon_query_verified', resource: name }))
    }
  }, 180000)

  it('streams inserts and deletes across clients, applies live role revocation, renews beyond expiry, and resnapshots', async () => {
    const [note] = await db.insert(schema.notes).values({ userId: owner.id, title: 'Shared editor', content: 'private', accessLevel: 'editor' }).returning()
    const a = await connect('notes', editor.clerkUserId), b = await connect('notes', viewer.clerkUserId)
    const rows = (live: typeof a) => liveResult('notes', live.subscription.getSnapshot().data ?? []) as any[]
    expect(rows(a).some((row: any) => row._id === note.id)).toBe(true)
    expect(rows(b).some((row: any) => row._id === note.id)).toBe(false)
    const [shared] = await db.insert(schema.notes).values({ userId: owner.id, title: 'Viewer shared', content: 'synthetic', accessLevel: 'viewer' }).returning()
    for (const live of [a, b]) await expect.poll(() => rows(live).some((row: any) => row._id === shared.id), { timeout: 15000 }).toBe(true)
    await db.delete(schema.notes).where(eq(schema.notes.id, shared.id))
    for (const live of [a, b]) await expect.poll(() => rows(live).some((row: any) => row._id === shared.id), { timeout: 15000 }).toBe(false)
    await db.update(schema.users).set({ role: 'viewer' }).where(eq(schema.users.id, editor.id))
    await expect.poll(() => rows(a).some((row: any) => row._id === note.id), { timeout: 15000 }).toBe(false)
    // Prove automatic renewal crossed the initial capability lifetime, without
    // inspecting/logging bearer capabilities or relying on synthetic clocks.
    await expect.poll(() => a.refresh.currentQuery().expiresAt > a.query.expiresAt, { timeout: 65000, interval: 1000 }).toBe(true)
    const fresh = await connect('notes', editor.clerkUserId)
    expect(rows(fresh)).toEqual(rows(a))
    activeSessions.delete(editor.clerkUserId)
    expect((await app.request('/api/live/notes', { headers: { authorization: `Bearer ${editor.clerkUserId}` } })).status).toBe(401)
  }, 120000)
})

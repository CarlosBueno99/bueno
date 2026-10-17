import { afterEach, expect, it } from 'vitest'
import { fixture, testConfig } from '../fixtures'
import { createApp } from '../../server/app'
let f: Awaited<ReturnType<typeof fixture>> | undefined
afterEach(async () => { await f?.pg.close() })
const neon = { neonRealtimeDatabase: 'synthetic', neonRealtimeUrl: 'wss://realtime.example.test', neonRealtimeSecret: `nrt_live_1${Buffer.alloc(32, 7).toString('base64url')}` }
it('mints expiring, opaque, user-specific capabilities during read-only maintenance and rejects arbitrary SQL', async () => {
  f = await fixture(undefined, { ...neon, maintenance: true })
  const first = await f.request('/api/live/notes', 'user_editor')
  expect(first.status).toBe(200)
  expect(first.headers.get('cache-control')).toContain('no-store')
  const body = await first.json()
  expect(body.url).toBe(neon.neonRealtimeUrl)
  expect(body.query.expiresAt - Date.now()).toBeGreaterThan(45000)
  expect(body.query.expiresAt - Date.now()).toBeLessThanOrEqual(60000)
  expect(JSON.stringify(body)).not.toContain('user_editor')
  expect(JSON.stringify(body)).not.toContain(neon.neonRealtimeSecret)
  const second = await (await f.request('/api/live/notes', 'user_viewer')).json()
  expect(second.query.queryFingerprint).not.toBe(body.query.queryFingerprint)
  expect((await f.request('/api/live/notes')).status).toBe(401)
  expect((await f.request('/api/live/jobs', 'user_viewer')).status).toBe(403)
  expect((await f.request('/api/live/locations-owner', 'user_viewer')).status).toBe(403)
  expect((await f.request('/api/live/notes?sql=SELECT%20*%20FROM%20users', 'user_owner')).status).toBe(422)
  expect((await f.request('/api/live/credentials', 'user_owner')).status).toBe(404)
  expect((await f.request('/api/sync/notes?offset=-1', 'user_owner')).status).toBe(404)
})
it('requires a live Clerk session at every capability renewal and fails closed without configuration', async () => {
  f = await fixture()
  expect((await f.request('/api/live/dashboard')).status).toBe(503)
  const app = createApp({ db: f.db, config: { ...testConfig, ...neon }, authenticate: async () => ({ subject: 'user_owner', sessionId: 'revoked' }), verifySession: async () => false })
  expect((await app.request('/api/live/dashboard')).status).toBe(401)
})

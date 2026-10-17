import { afterEach, expect, it, vi } from 'vitest'
import { fixture, testConfig } from '../fixtures'
import { createApp } from '../../server/app'
import { LIVE_LIMITS, SESSION_CHECK_MS } from '../../server/routes/realtime'
import { FixedWindowLimiter, clientAddress } from '../../server/security/rate-limit'
let f: Awaited<ReturnType<typeof fixture>> | undefined
afterEach(async () => { vi.useRealTimers(); await f?.pg.close(); f = undefined })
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
it('shares one anonymous public capability and still rejects anonymous private resources', async () => {
  f = await fixture(undefined, neon)
  const first = await (await f.request('/api/live/dashboard')).json()
  const second = await (await f.request('/api/live/dashboard')).json()
  expect(second.query).toEqual(first.query)
  const me = await (await f.request('/api/live/me')).json()
  expect(me.query.queryFingerprint).not.toBe(first.query.queryFingerprint)
  const signedIn = await (await f.request('/api/live/dashboard', 'user_owner')).json()
  expect(signedIn.query.queryFingerprint).not.toBe(first.query.queryFingerprint)
  expect((await f.request('/api/live/notes')).status).toBe(401)
  expect((await f.request('/api/live/credentials')).status).toBe(404)
})
it('rate-limits capability issuance per signed-in subject and per anonymous client address', async () => {
  f = await fixture(undefined, neon)
  for (let i = 0; i < LIVE_LIMITS.user; i++)
    expect((await f.request('/api/live/me', 'user_viewer')).status).toBe(200)
  const limited = await f.request('/api/live/me', 'user_viewer')
  expect(limited.status).toBe(429)
  expect((await f.request('/api/live/me', 'user_editor')).status).toBe(200)
  const from = (ip: string) => f!.request('/api/live/dashboard', undefined, 'GET', undefined, { 'x-real-ip': ip })
  for (let i = 0; i < LIVE_LIMITS.anonymous; i++) expect((await from('203.0.113.1')).status).toBe(200)
  expect((await from('203.0.113.1')).status).toBe(429)
  expect((await from('203.0.113.2')).status).toBe(200)
})
it('reuses an active Clerk session check briefly but never caches an inactive session', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  f = await fixture()
  let active = true
  const verifySession = vi.fn(async () => active)
  const app = createApp({ db: f.db, config: { ...testConfig, ...neon }, authenticate: async () => ({ subject: 'user_owner', sessionId: 'session' }), verifySession })
  expect((await app.request('/api/live/me')).status).toBe(200)
  expect((await app.request('/api/live/me')).status).toBe(200)
  expect(verifySession).toHaveBeenCalledTimes(1)
  active = false
  vi.advanceTimersByTime(SESSION_CHECK_MS + 1)
  expect((await app.request('/api/live/me')).status).toBe(401)
  active = true
  expect((await app.request('/api/live/me')).status).toBe(200)
  active = false
  vi.advanceTimersByTime(SESSION_CHECK_MS + 1)
  expect((await app.request('/api/live/me')).status).toBe(401)
  expect((await app.request('/api/live/me')).status).toBe(401)
  expect(verifySession).toHaveBeenCalledTimes(5)
})
it('limits within one window and resets on the next', () => {
  let now = 0
  const limiter = new FixedWindowLimiter(2, 1000, () => now)
  expect([limiter.allow('a'), limiter.allow('a'), limiter.allow('a'), limiter.allow('b')]).toEqual([true, true, false, true])
  now = 1000
  expect(limiter.allow('a')).toBe(true)
  const headers = (values: Record<string, string>) => (name: string) => values[name]
  expect(clientAddress(headers({ 'x-real-ip': '198.51.100.7', 'x-forwarded-for': '1.1.1.1' }))).toBe('198.51.100.7')
  expect(clientAddress(headers({ 'x-forwarded-for': '1.1.1.1, 198.51.100.8' }))).toBe('198.51.100.8')
  expect(clientAddress(headers({}))).toBe('unknown')
})

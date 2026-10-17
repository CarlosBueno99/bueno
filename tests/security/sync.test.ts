import { afterEach, beforeEach, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { fixture, testConfig } from '../fixtures'
import {
  signHandle,
  verifyHandle,
  validateProtocol,
  MAX_SYNC_BYTES,
} from '../../server/routes/sync'
import { defineShape } from '../../server/sync/shapes'
import { users } from '../../server/db/schema'
let f: Awaited<ReturnType<typeof fixture>>
afterEach(async () => {
  if (f) await f.pg.close()
})
it('rejects browser-controlled shapes and signs handles to exact authorization context', () => {
  expect(() =>
    validateProtocol(new URLSearchParams('offset=0_inf&log=full&live=true')),
  ).not.toThrow()
  for (const input of [
    'table=integration_credentials',
    'where=TRUE',
    'columns=spotify_refresh_token',
    'secret=forged',
    'live_sse=true',
    'offset=0_0&offset=-1',
    'offset=not-an-offset',
  ])
    expect(() => validateProtocol(new URLSearchParams(input))).toThrow()
  const shape = defineShape('notes', { id: 'a', role: 'viewer' }, 'owner'),
    handle = signHandle(
      'upstream-handle',
      shape.scope,
      testConfig.syncSigningSecret,
    )
  expect(verifyHandle(handle, shape.scope, testConfig.syncSigningSecret)).toBe(
    'upstream-handle',
  )
  expect(() =>
    verifyHandle(
      handle,
      defineShape('notes', { id: 'b', role: 'viewer' }, 'owner').scope,
      testConfig.syncSigningSecret,
    ),
  ).toThrow()
  expect(() =>
    verifyHandle(
      handle,
      defineShape('notes', { id: 'a', role: 'owner' }, 'owner').scope,
      testConfig.syncSigningSecret,
    ),
  ).toThrow()
  expect(() =>
    defineShape('integration_credentials', { id: 'a', role: 'owner' }, 'owner'),
  ).toThrow()
})
it('proxies only safe columns, parameterized row policy, and private cache headers', async () => {
  let called: URL | undefined
  f = await fixture((async (url) => {
    called = new URL(String(url))
    return new Response('[]', {
      headers: {
        'electric-handle': 'handle',
        'electric-offset': '0_0',
        'electric-schema': '{}',
        'content-encoding': 'gzip',
        'content-length': '1',
      },
    })
  }) as typeof fetch)
  const response = await f.request('/api/sync/notes?offset=-1', 'user_editor')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(response.headers.has('content-length')).toBe(false)
  expect(response.headers.has('content-encoding')).toBe(false)
  expect(called!.searchParams.get('columns')).not.toMatch(
    /content|token|credential/,
  )
  expect(called!.searchParams.get('where')).toContain('$1')
  expect(called!.searchParams.get('params[1]')).toBe(f.editor.id)
  expect(response.headers.get('electric-handle')).not.toBe('handle')
  expect(
    (await f.request('/api/sync/notes?offset=-1&table=users', 'user_editor'))
      .status,
  ).toBe(422)
  expect((await f.request('/api/sync/notes?offset=-1')).status).toBe(401)
})
it('drops buffered bytes if the caller role changes while the poll is open', async () => {
  f = await fixture((async () => {
    await f.db
      .update(users)
      .set({ role: 'viewer' })
      .where(eq(users.id, f.editor.id))
    return new Response('[{"value":{"id":"private"}}]', {
      headers: {
        'electric-handle': 'handle',
        'electric-offset': '0_0',
        'electric-schema': '{}',
      },
    })
  }) as typeof fetch)
  const response = await f.request('/api/sync/notes?offset=-1', 'user_editor')
  expect(response.status).toBe(403)
  expect(await response.text()).not.toContain('private')
})
it('bounds response bytes before forwarding', async () => {
  f = await fixture(
    (async () => new Response('x'.repeat(MAX_SYNC_BYTES + 1))) as typeof fetch,
  )
  expect(
    (await f.request('/api/sync/notes?offset=-1', 'user_editor')).status,
  ).toBe(502)
})
it('keeps upstream credential failure distinct from caller denial and accepts empty live responses', async () => {
  let calls = 0
  f = await fixture((async () =>
    ++calls === 1
      ? new Response('sensitive upstream diagnostics', { status: 403 })
      : new Response(null, {
          status: 204,
          headers: { 'electric-handle': 'handle', 'electric-offset': '0_inf' },
        })) as typeof fetch)
  const failed = await f.request('/api/sync/notes?offset=-1', 'user_editor')
  expect(failed.status).toBe(503)
  expect(await failed.text()).not.toContain('sensitive')
  const live = await f.request('/api/sync/notes?offset=-1', 'user_editor')
  expect(live.status).toBe(204)
  expect(await live.text()).toBe('')
})

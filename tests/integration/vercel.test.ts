import { expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const app = new Hono()
app.get('/api/health', (c) => c.json({ ok: true }))
app.get(
  '/api/live',
  (c) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('ready'))
          controller.close()
        },
      }),
      { headers: { 'Cache-Control': 'private, no-store' } },
    ),
)
app.all('/api/*', (c) => c.json({ error: 'API route not found' }, 404))
vi.mock('../../server/runtime', () => ({ getApp: () => app }))

it('uses Vercel’s fetch export for API responses and readable bodies', async () => {
  const { default: adapter } = await import('../../api/[...route]')
  expect(
    await (
      await adapter.fetch(new Request('https://app.test/api/health'))
    ).json(),
  ).toEqual({ ok: true })
  const live = await adapter.fetch(new Request('https://app.test/api/live'))
  expect(live.headers.get('cache-control')).toBe('private, no-store')
  expect(await live.text()).toBe('ready')
  expect(
    (await adapter.fetch(new Request('https://app.test/api/unknown'))).status,
  ).toBe(404)
})

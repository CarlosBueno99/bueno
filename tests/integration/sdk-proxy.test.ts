import { expect, it } from 'vitest'
import { ShapeStream } from '@electric-sql/client'
import { fixture } from '../fixtures'
it('runs the pinned Electric client through Hono initial/continuation requests', async () => {
  let upstreamCalls = 0,
    denied: string | undefined
  const f = await fixture((async () => {
    upstreamCalls++
    return new Response(
      JSON.stringify([{ headers: { control: 'up-to-date' } }]),
      {
        headers: {
          'electric-offset': '0_0',
          'electric-handle': 'upstream-handle',
          'electric-schema': '{}',
          'electric-up-to-date': 'true',
          'electric-cursor': '123',
        },
      },
    )
  }) as typeof fetch)
  const controller = new AbortController()
  try {
    const completed = new Promise<void>((resolve, reject) => {
      const stream = new ShapeStream({
        url: 'http://app.test/api/sync/notes',
        headers: { Authorization: 'Bearer user_editor' },
        signal: controller.signal,
        liveSse: false,
        fetchClient: (async (input, init) => {
          const request = new Request(String(input), init),
            response = await f.app.fetch(request)
          if (!response.ok) {
            denied = await response.clone().text()
            reject(new Error(denied))
          }
          return response
        }) as typeof fetch,
        onError: (error) => {
          reject(error)
          return undefined
        },
      })
      let deliveries = 0
      stream.subscribe(() => {
        deliveries++
        if (deliveries >= 2) {
          controller.abort()
          resolve()
        }
      })
    })
    await completed
    expect(upstreamCalls).toBeGreaterThanOrEqual(2)
    expect(denied).toBeUndefined()
  } finally {
    controller.abort()
    await f.pg.close()
  }
})

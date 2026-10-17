import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/lib/api'
const sdk = vi.hoisted(() => ({ clients: [] as any[], refreshers: [] as any[] }))
vi.mock('@neon/realtime/client', () => ({
  createRealtimeClient: vi.fn(() => {
    const client = {
      subscriptions: [] as any[],
      subscribe: vi.fn(() => {
        const listeners: ((value: any) => void)[] = []
        const subscription = { onChange: (fn: any) => { listeners.push(fn); return () => {} }, renew: vi.fn(async () => {}), unsubscribe: vi.fn(), emit: (snapshot: any) => listeners.forEach(fn => fn(snapshot)) }
        client.subscriptions.push(subscription)
        return subscription
      }),
      close: vi.fn(),
    }
    sdk.clients.push(client)
    return client
  }),
  QueryRefreshController: class {
    start = vi.fn(); stop = vi.fn()
    constructor(public options: any) { sdk.refreshers.push(this) }
  },
}))
import { NeonLiveRegistry } from '../../src/lib/neon-live'
let registry: NeonLiveRegistry
const capability = () => ({ url: 'wss://realtime.example.test', query: { capability: 'opaque', queryFingerprint: 'same-query', expiresAt: Date.now() + 60000 } })
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
beforeEach(() => { sdk.clients.length = 0; sdk.refreshers.length = 0; vi.useFakeTimers() })
afterEach(() => { registry?.close(); vi.useRealTimers(); vi.clearAllMocks() })

it('shares one socket and resource subscription, materializes full data, and disposes the last listener', async () => {
  const request = vi.fn(async () => capability()), denied = vi.fn()
  registry = new NeonLiveRegistry(request, denied)
  const a = vi.fn(), b = vi.fn(), state = vi.fn()
  const stopA = registry.watch('notes', a, state)
  const stopB = registry.watch('notes', b, state)
  registry.watch('me', vi.fn(), state)
  await tick()
  expect(request).toHaveBeenCalledTimes(2)
  expect(sdk.clients).toHaveLength(1)
  expect(sdk.clients[0].subscriptions).toHaveLength(2)
  sdk.clients[0].subscriptions[0].emit({ status: 'live', data: [{ id: 'note', title: 'Full live content', createdAt: new Date(0), updatedAt: new Date(0) }] })
  expect(a).toHaveBeenCalledWith([{ _id: 'note', title: 'Full live content', createdAt: 0, updatedAt: 0 }])
  expect(b).toHaveBeenCalledWith(a.mock.calls[0][0])
  stopA()
  expect(sdk.clients[0].subscriptions[0].unsubscribe).not.toHaveBeenCalled()
  stopB()
  expect(sdk.clients[0].subscriptions[0].unsubscribe).toHaveBeenCalledTimes(1)
})

it('drops late capability responses on sign-out and can reopen after StrictMode cleanup', async () => {
  let resolve!: (value: ReturnType<typeof capability>) => void
  const request = vi.fn(() => new Promise<ReturnType<typeof capability>>(r => { resolve = r }))
  registry = new NeonLiveRegistry(request, vi.fn())
  const data = vi.fn()
  registry.watch('notes', data, vi.fn())
  registry.close()
  resolve(capability()); await tick()
  expect(sdk.clients).toHaveLength(0)
  request.mockResolvedValue(capability())
  registry.watch('notes', data, vi.fn()); await tick()
  expect(sdk.clients).toHaveLength(1)
})

it('closes subscriptions and clears private state on denied renewal instead of retaining old capabilities', async () => {
  const request = vi.fn(async () => capability()), denied = vi.fn()
  registry = new NeonLiveRegistry(request, denied)
  registry.watch('notes', vi.fn(), vi.fn()); await tick()
  request.mockRejectedValue(new ApiError(401, 'Session is no longer active'))
  await expect(sdk.refreshers[0].options.refreshQuery()).rejects.toThrow('Session is no longer active')
  expect(denied).toHaveBeenCalledTimes(1)
  expect(sdk.clients[0].close).toHaveBeenCalled()
  expect(sdk.refreshers[0].stop).toHaveBeenCalled()
})

it('marks transport failures for REST fallback, recreates a failed client, and cancels retries on cleanup', async () => {
  registry = new NeonLiveRegistry(vi.fn(async () => capability()), vi.fn())
  const state = vi.fn()
  registry.watch('notes', vi.fn(), state); await tick()
  sdk.clients[0].subscriptions[0].emit({ status: 'error', error: { code: 'connection_failed' } })
  expect(state).toHaveBeenLastCalledWith(false)
  expect(sdk.clients[0].close).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(5000); await tick()
  expect(sdk.clients).toHaveLength(2)
  sdk.clients[1].subscriptions[0].emit({ status: 'error' })
  registry.close()
  await vi.advanceTimersByTimeAsync(10000)
  expect(sdk.clients).toHaveLength(2)
})

it('stops capability renewals and sockets while hidden, then fetches fresh capabilities on visibility', async () => {
  const request = vi.fn(async () => capability())
  registry = new NeonLiveRegistry(request, vi.fn())
  registry.watch('notes', vi.fn(), vi.fn()); await tick()
  registry.setVisible(false)
  expect(sdk.clients[0].close).toHaveBeenCalled()
  expect(sdk.refreshers[0].stop).toHaveBeenCalled()
  registry.watch('me', vi.fn(), vi.fn()); await tick()
  await vi.advanceTimersByTimeAsync(120000)
  expect(request).toHaveBeenCalledTimes(1)
  registry.setVisible(true); await tick()
  expect(sdk.clients).toHaveLength(2)
  expect(request).toHaveBeenCalledTimes(3)
})

import { expect, it } from 'vitest'
import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { liveCacheWriter } from '../../src/lib/live-cache'

async function pendingWrite(client: QueryClient) {
  let finish: ((ok: boolean) => void) | undefined
  const observer = new MutationObserver(client, {
    mutationKey: ['notes-write'],
    mutationFn: () =>
      new Promise((resolve, reject) => {
        finish = (ok) => (ok ? resolve('saved') : reject(new Error('failed')))
      }),
  })
  const done = observer.mutate().catch(() => {})
  // The mutation function starts on a later microtask.
  while (!finish) await Promise.resolve()
  return { finish, done }
}

it('defers live notes during an optimistic write and applies the latest result once it settles', async () => {
  const client = new QueryClient()
  const cache = liveCacheWriter(client, 'notes')
  cache.write(['initial'])
  expect(client.getQueryData(['notes'])).toEqual(['initial'])
  const write = await pendingWrite(client)
  client.setQueryData(['notes'], ['optimistic', 'initial'])
  // A concurrent change from another tab arrives mid-write, then a newer one.
  cache.write(['remote'])
  cache.write(['remote', 'saved'])
  expect(client.getQueryData(['notes'])).toEqual(['optimistic', 'initial'])
  write.finish(true)
  await write.done
  expect(client.getQueryData(['notes'])).toEqual(['remote', 'saved'])
  cache.stop()
})

it('applies the deferred server result after a failed write and stops after cleanup', async () => {
  const client = new QueryClient()
  const cache = liveCacheWriter(client, 'notes')
  const write = await pendingWrite(client)
  cache.write(['server'])
  write.finish(false)
  await write.done
  expect(client.getQueryData(['notes'])).toEqual(['server'])
  const late = await pendingWrite(client)
  cache.write(['after-cleanup'])
  cache.stop()
  late.finish(true)
  await late.done
  expect(client.getQueryData(['notes'])).toEqual(['server'])
})

it('writes other resources immediately, even while notes are being written', async () => {
  const client = new QueryClient()
  const cache = liveCacheWriter(client, 'settings')
  const write = await pendingWrite(client)
  cache.write({ isConnected: true })
  expect(client.getQueryData(['settings'])).toEqual({ isConnected: true })
  write.finish(true)
  await write.done
  cache.stop()
})

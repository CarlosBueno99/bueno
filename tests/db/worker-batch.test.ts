import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fixture, testConfig } from '../fixtures'
import { jobs } from '../../server/db/schema'
import { eq } from 'drizzle-orm'
import { runBatch } from '../../worker/batch'
let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => { f = await fixture() })
afterEach(async () => { await f.pg.close(); vi.restoreAllMocks() })
const config = { ...testConfig, ownerClerkId: 'no-scheduled-owner' }

it('leaves future retries persisted and exits rather than polling an idle queue', async () => {
  const [job] = await f.db.insert(jobs).values({ userId: f.editor.id, kind: 'steam' }).returning()
  const handler = vi.fn(async () => { throw new Error('Steam connection is not configured') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await runBatch(f.db, config, handler, { maxJobs: 25, deadline: Date.now() + 10000 })).toBe(1)
  expect(handler).toHaveBeenCalledTimes(1)
  const [stored] = await f.db.select().from(jobs).where(eq(jobs.id, job.id))
  expect(stored.state).toBe('pending')
  expect(stored.attempts).toBe(1)
  expect(stored.availableAt.getTime()).toBeGreaterThan(Date.now())
})

it('recovers interrupted work, drains a bounded batch, and leaves remaining work for the next invocation', async () => {
  const inserted = await f.db.insert(jobs).values([
    { userId: f.editor.id, kind: 'steam', state: 'running', attempts: 1 },
    { userId: f.viewer.id, kind: 'steam', availableAt: new Date(Date.now() + 500) },
  ]).returning()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const handler = vi.fn(async () => ({ refreshed: 1 }))
  expect(await runBatch(f.db, config, handler, { maxJobs: 1, deadline: Date.now() + 10000 })).toBe(1)
  const rows = await f.db.select().from(jobs)
  expect(rows.find(r => r.id === inserted[0].id)).toMatchObject({ state: 'succeeded', attempts: 2 })
  expect(rows.find(r => r.id === inserted[1].id)).toMatchObject({ state: 'pending', attempts: 0 })
})

it('does not claim more work after its deadline or a shutdown request', async () => {
  await f.db.insert(jobs).values({ userId: f.editor.id, kind: 'steam' })
  const handler = vi.fn(async () => ({ refreshed: 1 }))
  expect(await runBatch(f.db, config, handler, { maxJobs: 10, deadline: 0 })).toBe(0)
  expect(await runBatch(f.db, config, handler, { maxJobs: 10, deadline: Date.now() + 10000, stopping: () => true })).toBe(0)
  expect(handler).not.toHaveBeenCalled()
})

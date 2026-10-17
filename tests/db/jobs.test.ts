import { afterEach, beforeEach, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { fixture, testConfig } from '../fixtures'
import {
  enqueue,
  claimJob,
  finishJob,
  recoverJobs,
  schedules,
} from '../../server/jobs/queue'
import { scheduleDueJobs } from '../../server/jobs/scheduler'
import { websiteSettings, jobs } from '../../server/db/schema'
let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  f = await fixture()
})
afterEach(async () => {
  await f.pg.close()
})
it('runs the three source schedules with owner-only providers and all configured CS2 targets', async () => {
  expect(schedules).toEqual({ spotify: 600000, steam: 3600000, cs2: 1800000 })
  await f.db.insert(websiteSettings).values({
    userId: f.editor.id,
    hasShareCodeAuthToken: true,
    steamId: '76561198000000000',
    lastShareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
  })
  await scheduleDueJobs(f.db, testConfig, 0)
  await scheduleDueJobs(f.db, testConfig, 0)
  const rows = await f.db.select().from(jobs)
  expect(rows).toHaveLength(3)
  expect(rows.find((j) => j.kind === 'spotify')?.userId).toBe(f.owner.id)
  expect(rows.find((j) => j.kind === 'steam')?.userId).toBe(f.owner.id)
  expect(rows.find((j) => j.kind === 'cs2')?.userId).toBe(f.editor.id)
})
it('claims without overlap and resumes unfinished work after restart', async () => {
  await enqueue(f.db, f.owner.id, 'cs2')
  const a = await claimJob(f.db)
  expect(a?.state).toBe('running')
  expect(await claimJob(f.db)).toBe(null)
  await recoverJobs(f.db)
  const b = await claimJob(f.db)
  expect(b?.id).toBe(a?.id)
  expect(b?.attempts).toBe(2)
  await finishJob(f.db, b!, { archived: 1 })
  expect((await f.db.select().from(jobs))[0].state).toBe('succeeded')
})
it('bounds retry attempts and preserves visible failures', async () => {
  await enqueue(f.db, f.owner.id, 'spotify')
  let job = await claimJob(f.db)
  for (let i = 0; i < 3; i++) {
    await finishJob(f.db, job!, undefined, 'Synthetic upstream unavailable')
    if (i < 2) {
      await f.db
        .update(jobs)
        .set({ availableAt: new Date(0) })
        .where(eq(jobs.id, job!.id))
      job = await claimJob(f.db)
    }
  }
  expect((await f.db.select().from(jobs))[0]).toMatchObject({
    state: 'failed',
    attempts: 3,
    error: 'Synthetic upstream unavailable',
  })
})
it('bounds recovery attempts across repeated worker crashes', async () => {
  await enqueue(f.db, f.owner.id, 'cs2')
  for (let i = 0; i < 3; i++) {
    await claimJob(f.db)
    await recoverJobs(f.db)
  }
  expect(await claimJob(f.db)).toBeNull()
  expect((await f.db.select().from(jobs))[0]).toMatchObject({
    state: 'failed',
    attempts: 3,
  })
})

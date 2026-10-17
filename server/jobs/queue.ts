import { and, eq, inArray, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { Database } from '../db/client'
import { jobs } from '../db/schema'
import type { JobKind, ScheduledJobKind } from '../../shared/contracts'
export const schedules: Record<ScheduledJobKind, number> = {
  spotify: 600000,
  steam: 3600000,
  cs2: 1800000,
}
export async function enqueue(
  db: Pick<Database, 'insert' | 'select'>,
  userId: string,
  kind: JobKind,
  shareCode?: string,
  slot?: string,
) {
  const [created] = await db
    .insert(jobs)
    .values({ userId, kind, shareCode, slot })
    .onConflictDoNothing()
    .returning()
  if (created) return created
  const [active] = await db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.userId, userId),
        eq(jobs.kind, kind),
        inArray(jobs.state, ['pending', 'running']),
      ),
    )
  if (active && shareCode && active.shareCode !== shareCode)
    throw new HTTPException(409, {
      message: 'Another CS2 job is active; retry after it finishes',
    })
  return active ?? null
}
export async function recoverJobs(db: Database) {
  await db.transaction(async (tx) => {
    await tx
      .update(jobs)
      .set({
        state: 'failed',
        finishedAt: new Date(),
        error: 'Worker interrupted repeatedly; request a new job',
      })
      .where(and(eq(jobs.state, 'running'), sql`${jobs.attempts} >= 3`))
    await tx
      .update(jobs)
      .set({
        state: 'pending',
        availableAt: new Date(),
        error: 'Worker restarted; resuming persisted work',
      })
      .where(and(eq(jobs.state, 'running'), sql`${jobs.attempts} < 3`))
  })
}
export async function claimJob(db: Database) {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.state, 'pending'), sql`${jobs.availableAt} <= now()`))
      .orderBy(jobs.availableAt)
      .limit(1)
      .for('update', { skipLocked: true })
    if (!job) return null
    const [claimed] = await tx
      .update(jobs)
      .set({
        state: 'running',
        attempts: job.attempts + 1,
        startedAt: new Date(),
        error: null,
      })
      .where(eq(jobs.id, job.id))
      .returning()
    return claimed
  })
}
export async function finishJob(
  db: Database,
  job: typeof jobs.$inferSelect,
  result?: Record<string, number>,
  error?: string,
) {
  const retry = !!error && job.attempts < 3
  await db
    .update(jobs)
    .set({
      state: error ? (retry ? 'pending' : 'failed') : 'succeeded',
      result,
      error: error ?? null,
      availableAt: new Date(Date.now() + 1000 * 2 ** job.attempts),
      finishedAt: retry ? null : new Date(),
    })
    .where(eq(jobs.id, job.id))
}

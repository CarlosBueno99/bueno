import type { Database } from '../server/db/client'
import type { Config } from '../server/config'
import type { jobs } from '../server/db/schema'
import { recoverJobs, claimJob, finishJob } from '../server/jobs/queue'
import { scheduleDueJobs } from '../server/jobs/scheduler'
import { UpstreamError } from '../server/services/http'

type Handler = (job: typeof jobs.$inferSelect) => Promise<Record<string, number>>

// The caller holds the session-level leader lock for this entire batch.
// Future retries stay persisted for the next cron run; there is no idle polling.
export async function runBatch(
  db: Database,
  config: Config,
  handle: Handler,
  options: {
    maxJobs: number
    deadline: number
    stopping?: () => boolean
    now?: () => number
  },
) {
  const now = options.now ?? Date.now
  await recoverJobs(db)
  await scheduleDueJobs(db, config, now())
  let processed = 0
  while (
    processed < options.maxJobs &&
    now() < options.deadline &&
    !options.stopping?.()
  ) {
    const job = await claimJob(db)
    if (!job) break
    const started = now()
    try {
      await finishJob(db, job, await handle(job))
      console.log(JSON.stringify({ event: 'job_finished', kind: job.kind, state: 'succeeded', durationMs: now() - started }))
    } catch (error) {
      const message =
        error instanceof UpstreamError
          ? error.message
          : error instanceof Error &&
              /^(?:Spotify connection|Steam connection|Steam settings|CS2 token|Worker Steam|Steam worker|Steam coordinator|Steam Guard|\d+ demo archives|Steam match discovery|YouTube)/.test(error.message)
            ? error.message
            : 'Job failed; inspect provider and service configuration'
      await finishJob(db, job, undefined, message)
      console.error(JSON.stringify({ event: 'job_finished', kind: job.kind, state: 'failed', attempts: job.attempts, durationMs: now() - started }))
    }
    processed++
  }
  return processed
}

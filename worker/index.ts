import { writeSync } from 'node:fs'
import { Client } from 'pg'
import { createDatabase } from '../server/db/client'
import { readConfig } from '../server/config'
import { handleJob } from '../server/jobs/handlers'
import { runBatch } from './batch'

const workerFailure = (error: unknown) => JSON.stringify({
  event: 'worker_failed',
  name: error instanceof Error ? error.name : 'Error',
})

async function main() {
  const once = process.env.WORKER_MODE === 'once'
  if (process.env.WORKER_MODE && !['once', 'continuous'].includes(process.env.WORKER_MODE))
    throw new Error('WORKER_MODE must be once or continuous')
  const maxJobs = Number(process.env.WORKER_MAX_JOBS ?? 25)
  const maxSeconds = Number(process.env.WORKER_MAX_SECONDS ?? 240)
  if (!Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 1000 || !Number.isInteger(maxSeconds) || maxSeconds < 1 || maxSeconds > 3600)
    throw new Error('Worker batch limits invalid')
  const config = readConfig()
  if (once && (config.maintenance || process.env.WORKER_ENABLED !== 'true')) {
    console.log(JSON.stringify({ event: 'worker_disabled' }))
    return
  }
  if (!process.env.DATABASE_URL || !process.env.DATABASE_DIRECT_URL)
    throw new Error('Worker requires pooled and direct database URLs')
  const { db, pool } = createDatabase(process.env.DATABASE_URL)
  const leader = new Client({
    connectionString: process.env.DATABASE_DIRECT_URL,
    keepAlive: true,
    connectionTimeoutMillis: 5000,
  })
  let acquired = false
  let expectedEnd = false
  let batchFailure: string | undefined
  const onLockConnectionLost = () => {
    // Don't drain an in-flight job without leadership. A later run will
    // recover persisted work after acquiring the lock itself.
    const yieldToNextRun = once && acquired && batchFailure === undefined
    try {
      if (batchFailure !== undefined) writeSync(2, `${batchFailure}\n`)
      writeSync(2, `${JSON.stringify({
        event: 'worker_lock_connection_lost',
        outcome: yieldToNextRun ? 'yielded_lock' : 'failed',
        level: yieldToNextRun ? 'warn' : 'error',
      })}\n`)
    } finally {
      process.exit(yieldToNextRun ? 0 : 1)
    }
  }
  leader.on('error', onLockConnectionLost)
  leader.on('end', () => {
    if (!expectedEnd) onLockConnectionLost()
  })
  await leader.connect()
  const result = await leader.query(
    'select pg_try_advisory_lock(984103) as acquired',
  )
  acquired = result.rows[0].acquired
  if (!acquired) {
    expectedEnd = true
    await leader.end()
    await pool.end()
    if (once) {
      console.log(JSON.stringify({ event: 'worker_leader_busy' }))
      return
    }
    throw new Error('Another worker owns the scheduler lock')
  }
  let stopping = false
  const deadlineTimer = once
    ? setTimeout(() => {
        // A stuck provider must not turn a cron job into an always-on service.
        // Closing the process releases leadership; the next run recovers its job.
        console.error(JSON.stringify({ event: 'worker_batch_deadline' }))
        process.exit(1)
      }, maxSeconds * 1000 + 10000)
    : undefined
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.on(signal, () => {
      stopping = true
    })
  console.log(JSON.stringify({ event: 'worker_started' }))
  try {
    while (!stopping) {
      if (config.maintenance || process.env.WORKER_ENABLED !== 'true') {
        await new Promise((r) => setTimeout(r, 1000))
        continue
      }
      await runBatch(db, config, (job) => handleJob(db, config, job), {
        maxJobs,
        deadline: Date.now() + maxSeconds * 1000,
        stopping: () => stopping,
      })
      if (once) break
      await new Promise((r) => setTimeout(r, 1000))
    }
  } catch (error) {
    batchFailure = workerFailure(error)
    throw error
  } finally {
    clearTimeout(deadlineTimer)
    await leader.query('select pg_advisory_unlock(984103)')
    expectedEnd = true
    await leader.end()
    await pool.end()
  }
}
main().catch((error) => {
  console.error(workerFailure(error))
  process.exitCode = 1
})

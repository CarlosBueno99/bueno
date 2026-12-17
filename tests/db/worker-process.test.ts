import { spawnSync } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { expect, test } from 'vitest'

// Exercise the real entry point without connecting to a database. The pooled
// operation stays pending when the separate advisory-lock connection drops.
const preload = `
  import { createRequire } from 'node:module';
  const { Client, Pool } = createRequire(process.cwd() + '/package.json')('pg');
  Client.prototype.connect = async function () {};
  Client.prototype.query = async function (sql) {
    if (process.env.TEST_LOCK_EVENT === 'cleanup-error') {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
      this.emit('error', new Error('test disconnect during cleanup'));
    }
    if (!sql.includes('pg_try_advisory_lock')) throw new Error('Unexpected unlock');
    setImmediate(() => this.emit(process.env.TEST_LOCK_EVENT, new Error('test disconnect')));
    return { rows: [{ acquired: true }] };
  };
  Pool.prototype.connect = async () => {
    if (process.env.TEST_LOCK_EVENT === 'cleanup-error') throw new Error('test batch failure');
    return new Promise(() => {});
  };
`

function runWorker(mode: string, event: string) {
  const result = spawnSync(process.execPath, [
    '--import', 'tsx', '--import', `data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`,
    'worker/index.ts',
  ], {
    env: {
      PATH: process.env.PATH,
      WORKER_MODE: mode,
      WORKER_ENABLED: 'true',
      DATABASE_URL: 'postgres://localhost/unused',
      DATABASE_DIRECT_URL: 'postgres://localhost/unused',
      TEST_LOCK_EVENT: event,
    },
    encoding: 'utf8',
    timeout: 5000,
  })
  expect(result.error).toBeUndefined()
  expect(result.stdout).toContain('worker_started')
  return result
}

test.each(['error', 'end'])('scheduled worker logs lock loss (%s) and yields to the next run', (event) => {
  const result = runWorker('once', event)
  expect(result.status).toBe(0)
  expect(result.stderr).toContain('worker_lock_connection_lost')
})

test('continuous worker still exits nonzero on lock loss so it can restart', () => {
  const result = runWorker('continuous', 'error')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('worker_lock_connection_lost')
})

test('a scheduled worker does not mask a batch failure if the lock drops during cleanup', () => {
  const result = runWorker('once', 'cleanup-error')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('worker_failed')
  expect(result.stderr).toContain('worker_lock_connection_lost')
})

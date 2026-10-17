import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import * as schema from './schema'
export function createDatabase(url: string) {
  const pool = new Pool({
    connectionString: url,
    max: 5,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  })
  pool.on('error', () =>
    console.error(JSON.stringify({ event: 'database_pool_error' })),
  )
  return { db: drizzle(pool, { schema }), pool }
}
export type Database = ReturnType<typeof createDatabase>['db']

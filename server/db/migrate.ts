import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createDatabase } from './client'
async function main() {
  if (!process.env.DATABASE_DIRECT_URL)
    throw new Error('DATABASE_DIRECT_URL is required')
  const { db, pool } = createDatabase(process.env.DATABASE_DIRECT_URL)
  try {
    await migrate(db, { migrationsFolder: 'drizzle' })
  } finally {
    await pool.end()
  }
}
main().catch((error) => {
  console.error(
    JSON.stringify({
      event: 'schema_migration_failed',
      name: error instanceof Error ? error.name : 'Error',
    }),
  )
  process.exitCode = 1
})

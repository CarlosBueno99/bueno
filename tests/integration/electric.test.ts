import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { eq, inArray } from 'drizzle-orm'
import { Shape, ShapeStream } from '@electric-sql/client'
import * as schema from '../../server/db/schema'
import { createApp } from '../../server/app'
import { testConfig } from '../fixtures'
import { verifyHandle } from '../../server/routes/sync'
import { defineShape } from '../../server/sync/shapes'

const databaseUrl = process.env.TEST_DATABASE_URL
const electricUrl = process.env.TEST_ELECTRIC_URL
const electricSecret = process.env.TEST_ELECTRIC_SECRET
const suite =
  databaseUrl && electricUrl && electricSecret ? describe : describe.skip

suite('real Postgres → Electric → authenticated Hono → pinned SDK', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 5 })
  const db = drizzle(pool, { schema })
  const subject = `user_electric_${randomUUID()}`
  const controllers: AbortController[] = []
  let owner: typeof schema.users.$inferSelect
  let editor: typeof schema.users.$inferSelect

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: 'drizzle' })
    ;[owner, editor] = await db
      .insert(schema.users)
      .values([
        { clerkUserId: `${subject}_owner`, role: 'owner' },
        { clerkUserId: subject, role: 'editor' },
      ])
      .returning()
  })
  afterAll(async () => {
    for (const controller of controllers) controller.abort()
    if (owner && editor) {
      await db
        .delete(schema.notes)
        .where(inArray(schema.notes.userId, [owner.id, editor.id]))
      await db
        .delete(schema.users)
        .where(inArray(schema.users.id, [owner.id, editor.id]))
    }
    await pool.end()
  })

  it('replicates authorized snapshots, ACL removals, inserts, deletes and fresh resnapshots', async () => {
    const config = {
      ...testConfig,
      ownerClerkId: owner.clerkUserId,
      electricUrl: electricUrl!,
      electricSecret: electricSecret!,
    }
    const app = createApp({
      db,
      config,
      authenticate: async (request) =>
        request.headers.get('authorization') === `Bearer ${subject}`
          ? { subject, sessionId: 'synthetic' }
          : null,
    })
    const [hidden, shared, own] = await db
      .insert(schema.notes)
      .values([
        {
          userId: owner.id,
          title: 'Private',
          content: 'Never synchronized',
          accessLevel: 'owner',
        },
        {
          userId: owner.id,
          title: 'Shared',
          content: 'REST only',
          accessLevel: 'editor',
        },
        {
          userId: editor.id,
          title: 'Own',
          content: 'REST only',
          accessLevel: 'owner',
        },
      ])
      .returning()
    const failures: string[] = []
    const connect = () => {
      const controller = new AbortController()
      controllers.push(controller)
      return new Shape(
        new ShapeStream({
          url: 'https://app.test/api/sync/notes',
          liveSse: false,
          signal: controller.signal,
          headers: { Authorization: `Bearer ${subject}` },
          fetchClient: (async (input, init) => {
            const response = await app.fetch(new Request(String(input), init))
            if (!response.ok && response.status !== 409)
              failures.push(
                `${new URL(String(input)).searchParams.toString()}: ${response.status} ${await response.clone().text()}`,
              )
            return response
          }) as typeof fetch,
          onError: (error) => {
            failures.push(String(error))
            return {}
          },
          backoffOptions: { initialDelay: 100, maxDelay: 1000, multiplier: 2 },
        }),
      )
    }
    const shape = connect()
    const initial = await shape.rows
    expect(initial.some((row) => row.id === hidden.id)).toBe(false)
    expect(initial.some((row) => row.id === shared.id)).toBe(true)
    expect(initial.some((row) => row.id === own.id)).toBe(true)
    expect(
      initial.every((row) => !('content' in row) && !('title' in row)),
    ).toBe(true)

    await db
      .update(schema.notes)
      .set({ accessLevel: 'owner', updatedAt: new Date() })
      .where(eq(schema.notes.id, shared.id))
    await expect
      .poll(
        () => {
          if (failures.length) throw new Error(failures.join('\n'))
          return shape.currentRows.some((row) => row.id === shared.id)
        },
        {
          timeout: 15000,
        },
      )
      .toBe(false)
    const [created] = await db
      .insert(schema.notes)
      .values({
        userId: editor.id,
        title: 'Inserted',
        content: 'REST only',
        accessLevel: 'editor',
      })
      .returning()
    await expect
      .poll(() => shape.currentRows.some((row) => row.id === created.id), {
        timeout: 15000,
      })
      .toBe(true)
    // Cross the proxy's eight-second idle deadline, then prove continuation.
    await new Promise((resolve) => setTimeout(resolve, 9000))
    await db
      .update(schema.notes)
      .set({ accessLevel: 'owner', updatedAt: new Date() })
      .where(eq(schema.notes.id, created.id))
    await expect
      .poll(
        () =>
          shape.currentRows.find((row) => row.id === created.id)?.access_level,
        { timeout: 15000 },
      )
      .toBe('owner')
    await db.delete(schema.notes).where(eq(schema.notes.id, own.id))
    await expect
      .poll(() => shape.currentRows.some((row) => row.id === own.id), {
        timeout: 15000,
      })
      .toBe(false)
    const refreshed = await connect().rows
    expect(refreshed.some((row) => row.id === created.id)).toBe(true)
    expect(
      refreshed.some(
        (row) =>
          row.id === hidden.id || row.id === shared.id || row.id === own.id,
      ),
    ).toBe(false)

    if (process.env.TEST_ELECTRIC_RESTART === 'true') {
      const original = verifyHandle(
        shape.handle!,
        defineShape('notes', editor, owner.id).scope,
        config.syncSigningSecret,
      )
      await promisify(execFile)('docker', [
        'restart',
        'bueno-migration-electric',
      ])
      await expect
        .poll(
          async () => {
            try {
              return (await fetch(new URL('/v1/health', electricUrl))).status
            } catch {
              return 0
            }
          },
          { timeout: 20000 },
        )
        .toBe(200)
      const [afterRestart] = await db
        .insert(schema.notes)
        .values({
          userId: editor.id,
          title: 'After restart',
          content: 'REST only',
          accessLevel: 'editor',
        })
        .returning()
      await expect
        .poll(
          () => shape.currentRows.some((row) => row.id === afterRestart.id),
          { timeout: 20000 },
        )
        .toBe(true)
      expect(
        verifyHandle(
          shape.handle!,
          defineShape('notes', editor, owner.id).scope,
          config.syncSigningSecret,
        ),
      ).toBe(original)
    }

    const direct = new URL('/v1/shape', electricUrl)
    direct.searchParams.set('table', 'private_notes')
    direct.searchParams.set('offset', '-1')
    expect([401, 403]).toContain((await fetch(direct)).status)
    await db
      .update(schema.users)
      .set({ role: 'viewer' })
      .where(eq(schema.users.id, editor.id))
    const stale = await app.request(
      `/api/sync/notes?offset=${shape.lastOffset}&handle=${encodeURIComponent(shape.handle!)}`,
      { headers: { authorization: `Bearer ${subject}` } },
    )
    expect(stale.status).toBe(403)
  }, 60000)
})

import { afterAll, beforeAll, expect, it, describe } from 'vitest'
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import * as schema from '../../server/db/schema'
import { ensureUser } from '../../server/services/users'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { sourceTables } from '../../scripts/migration/transform'
import {
  importSnapshot,
  reconcileSnapshot,
  retrieveArchives,
} from '../../scripts/migration/import'
import { testConfig } from '../fixtures'
const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip
suite('isolated real Postgres migration/transactions', () => {
  const pool = new Pool({ connectionString: url, max: 5 }),
    db = drizzle(pool, { schema })
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: 'drizzle' })
  })
  afterAll(async () => {
    await pool.end()
  })
  it('enforces concurrent user uniqueness and viewer defaults', async () => {
    const subject = `user_pg_${Date.now()}`,
      users = await Promise.all(
        Array.from({ length: 5 }, () =>
          ensureUser(db, { subject, sessionId: 'synthetic' }),
        ),
      )
    expect(new Set(users.map((u) => u.id)).size).toBe(1)
    expect(users.every((u) => u.role === 'viewer')).toBe(true)
  })
  it('has an allowlisted publication and full replica identities', async () => {
    const result = await pool.query(
      "select tablename from pg_publication_tables where pubname='electric_publication_bueno'",
    )
    expect(result.rows.map((r) => r.tablename).sort()).toEqual(
      [
        'users',
        'website_settings',
        'steam_data',
        'spotify_data',
        'private_notes',
        'locations',
        'cs2_matches',
        'jobs',
      ].sort(),
    )
    const identities = await pool.query(
      "select relname, relreplident from pg_class where relname in (select tablename from pg_publication_tables where pubname='electric_publication_bueno')",
    )
    expect(identities.rows.every((r) => r.relreplident === 'f')).toBe(true)
  })
  it('round-trips all ten source tables twice through real Postgres and restricts account deletion', async () => {
    const id = randomUUID(),
      subject = `user_import_${id.replaceAll('-', '')}`,
      dataset = `pg-${id}`
    const base = { _id: id, _creationTime: 0 },
      owned = { ...base, userId: id }
    const input: Record<string, unknown[]> = Object.fromEntries(
      sourceTables.map((table) => [table, []]),
    )
    Object.assign(input, {
      users: [
        {
          ...base,
          name: 'Imported',
          email: 'owner@example.test',
          tokenIdentifier: 'reviewed source identity',
        },
      ],
      permissions: [{ ...owned, role: 'owner' }],
      websiteSettings: [
        {
          ...owned,
          steamId: '76561198000000000',
          spotifyRefreshToken: 'synthetic-secret',
          cs2LastShareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
        },
      ],
      steamData: [
        {
          ...owned,
          recentGames: [],
          csStats: { kills: 0, deaths: 1, timePlayed: 2, wins: 3 },
          lastUpdated: 0,
        },
      ],
      spotifyData: [
        {
          ...owned,
          topArtists: [],
          topGenres: [],
          recentlyPlayedTracks: [],
          lastUpdated: 0,
        },
      ],
      privateNotes: [
        {
          ...owned,
          title: 'Imported note',
          content: 'Preserved',
          accessLevel: 'owner',
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      locations: [
        {
          ...owned,
          url: 'https://maps.apple.com',
          latitude: 0,
          longitude: 0,
          altitude: 0,
          insertedDate: '1970-01-01T00:00:00.000Z',
          displayName: 'Test point',
        },
      ],
      cs2Matches: [
        {
          ...owned,
          steamId: '76561198000000000',
          shareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
          fetchedAt: 0,
          matchTime: '1970-01-01T00:00:00.000Z',
          teamScores: [0, 13],
          playerStats: {
            kills: 0,
            deaths: 0,
            assists: 0,
            headshots: 0,
            mvps: 0,
            score: 0,
          },
        },
      ],
      tasks: [{ ...owned, text: 'Retained', isCompleted: false }],
      cs2Demos: [
        {
          ...base,
          fileId: 'external-reference',
          parsedJson: { retained: true },
          createdAt: 0,
        },
      ],
    })
    const identities = {
      [id]: { clerkUserId: subject, role: 'owner' as const },
    }
    await importSnapshot(db, testConfig, dataset, input, identities, subject)
    await importSnapshot(db, testConfig, dataset, input, identities, subject)
    expect(
      (
        await reconcileSnapshot(
          db,
          testConfig,
          dataset,
          input,
          identities,
          subject,
        )
      ).ok,
    ).toBe(true)
    expect(await retrieveArchives(db, testConfig, dataset)).toHaveLength(2)
    const user = await ensureUser(db, { subject, sessionId: 'synthetic' })
    await db.insert(schema.notes).values({
      userId: user.id,
      title: 'Runtime row',
      content: 'Keep',
      accessLevel: 'owner',
    })
    await expect(
      db.delete(schema.users).where(eq(schema.users.id, user.id)),
    ).rejects.toThrow()
    const changed = { ...input, privateNotes: [] }
    await importSnapshot(db, testConfig, dataset, changed, identities, subject)
    expect(
      await db
        .select()
        .from(schema.notes)
        .where(eq(schema.notes.userId, user.id)),
    ).toMatchObject([{ title: 'Runtime row', content: 'Keep' }])
    expect(
      (
        await reconcileSnapshot(
          db,
          testConfig,
          dataset,
          changed,
          identities,
          subject,
        )
      ).ok,
    ).toBe(true)
  })
  it('allows only one dedicated worker session to own leadership', async () => {
    const first = await pool.connect(),
      second = await pool.connect()
    try {
      expect(
        (await first.query('select pg_try_advisory_lock(984103) as acquired'))
          .rows[0].acquired,
      ).toBe(true)
      expect(
        (await second.query('select pg_try_advisory_lock(984103) as acquired'))
          .rows[0].acquired,
      ).toBe(false)
      await first.query('select pg_advisory_unlock(984103)')
      expect(
        (await second.query('select pg_try_advisory_lock(984103) as acquired'))
          .rows[0].acquired,
      ).toBe(true)
    } finally {
      await first.query('select pg_advisory_unlock_all()')
      await second.query('select pg_advisory_unlock_all()')
      first.release()
      second.release()
    }
  })
})

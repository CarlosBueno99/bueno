import { afterEach, beforeEach, expect, it } from 'vitest'
import { fixture, testConfig } from '../fixtures'
import { sourceTables, deterministicId } from '../../scripts/migration/transform'
import {
  importSnapshot,
  reconcileSnapshot,
} from '../../scripts/migration/import'
import { users, notes, locations, migrationRows } from '../../server/db/schema'
import { retrieveArchives } from '../../scripts/migration/import'
import { eq } from 'drizzle-orm'
let f: Awaited<ReturnType<typeof fixture>>
const identities = {
  legacy: { clerkUserId: 'user_import_owner', role: 'owner' as const },
}
const snapshot = () => ({
  ...Object.fromEntries(sourceTables.map((t) => [t, []])),
  users: [
    {
      _id: 'legacy',
      _creationTime: 0,
      name: 'Imported Owner',
      email: 'owner@example.test',
      tokenIdentifier: 'legacy|identity',
    },
  ],
  permissions: [
    { _id: 'p', _creationTime: 0, userId: 'legacy', role: 'owner' },
  ],
  privateNotes: [
    {
      _id: 'note',
      _creationTime: 0,
      userId: 'legacy',
      title: 'Original',
      content: 'Retained',
      accessLevel: 'owner',
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  websiteSettings: [
    {
      _id: 'setting',
      _creationTime: 0,
      userId: 'legacy',
      spotifyRefreshToken: 'secret',
      steamId: '76561198000000000',
    },
  ],
  tasks: [
    {
      _id: 'task',
      _creationTime: 0,
      text: 'Retained task',
      isCompleted: false,
    },
  ],
})
beforeEach(async () => {
  f = await fixture()
})
afterEach(async () => {
  await f.pg.close()
})
it('archives invalid source coordinates without losing source JSON or retaining a stale imported point', async () => {
  const input = { ...snapshot(), locations: [{
    _id: 'loc', _creationTime: 0, userId: 'legacy', url: 'https://maps.apple.com',
    latitude: 0, longitude: 0 as any, altitude: { $float: 'AAAAAAAA+H8=' },
    insertedDate: '1970-01-01T00:00:00.000Z', displayName: 'Synthetic point',
  }] }
  await importSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner')
  expect(await f.db.select().from(locations)).toMatchObject([{ latitude: 0, longitude: 0, altitude: null }])
  await f.db.insert(locations).values({ userId: f.owner.id, url: 'https://maps.apple.com', latitude: 1, longitude: 1, insertedDate: new Date(0), displayName: 'Unrelated runtime point' })
  input.locations[0].longitude = { $float: 'AAAAAAAA+H8=' }
  await importSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner')
  expect(await f.db.select().from(locations)).toMatchObject([{ displayName: 'Unrelated runtime point' }])
  const archived = (await retrieveArchives(f.db, testConfig, 'test')).find(row => row.table === 'locations')
  expect(archived?.source.longitude).toEqual({ $float: 'AAAAAAAA+H8=' })
  expect((await reconcileSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner')).ok).toBe(true)
})
it('retains orphan-owned provider records in a reconciled encrypted archive without assigning another owner', async () => {
  const input = { ...snapshot(), steamData: [{ _id: 'historical', _creationTime: 0, userId: 'deleted-user', recentGames: [], lastUpdated: 0 }] }
  const options = { quarantineOrphans: true }
  await importSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner', options)
  expect((await retrieveArchives(f.db, testConfig, 'test')).find(row => row.table === 'steamData')?.source.userId).toBe('deleted-user')
  expect((await reconcileSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner', options)).ok).toBe(true)
})
it('repeats import without duplicates, retains archived data, and detects target tampering', async () => {
  const input = snapshot()
  await importSnapshot(
    f.db,
    testConfig,
    'test',
    input,
    identities,
    'user_import_owner',
  )
  await importSnapshot(
    f.db,
    testConfig,
    'test',
    input,
    identities,
    'user_import_owner',
  )
  expect(
    (
      await reconcileSnapshot(
        f.db,
        testConfig,
        'test',
        input,
        identities,
        'user_import_owner',
      )
    ).ok,
  ).toBe(true)
  expect(await f.db.select().from(notes)).toHaveLength(1)
  const [stored] = await f.db.select().from(notes)
  await f.db
    .update(notes)
    .set({ content: 'tampered' })
    .where(eq(notes.id, stored.id))
  expect(
    (
      await reconcileSnapshot(
        f.db,
        testConfig,
        'test',
        input,
        identities,
        'user_import_owner',
      )
    ).ok,
  ).toBe(false)
  const retained = await f.db.select().from(migrationRows)
  expect(
    retained.find((r) => r.sourceTable === 'tasks')?.sourceEncrypted,
  ).not.toContain('Retained task')
})
it('reconciles snapshot deletions only inside the imported dataset', async () => {
  const input = snapshot()
  await importSnapshot(
    f.db,
    testConfig,
    'test',
    input,
    identities,
    'user_import_owner',
  )
  const [other] = await f.db
    .insert(notes)
    .values({
      userId: f.editor.id,
      title: 'Unrelated',
      content: 'Untouched',
      accessLevel: 'editor',
    })
    .returning()
  input.privateNotes = []
  await importSnapshot(
    f.db,
    testConfig,
    'test',
    input,
    identities,
    'user_import_owner',
  )
  expect(await f.db.select().from(notes)).toMatchObject([
    { id: other.id, content: 'Untouched' },
  ])
  expect(
    (
      await reconcileSnapshot(
        f.db,
        testConfig,
        'test',
        input,
        identities,
        'user_import_owner',
      )
    ).ok,
  ).toBe(true)
})
it('rolls back the entire import on conflict', async () => {
  await f.db.insert(users).values({ clerkUserId: 'user_import_owner' })
  await expect(
    importSnapshot(
      f.db,
      testConfig,
      'test',
      snapshot(),
      identities,
      'user_import_owner',
    ),
  ).rejects.toThrow()
  expect(await f.db.select().from(migrationRows)).toEqual([])
  expect(await f.db.select().from(notes)).toEqual([])
})
it('reconciles multiple write batches and rejects a late unowned target without partial updates', async () => {
  const input = { ...snapshot(), locations: Array.from({ length: 205 }, (_, i) => ({
    _id: 'bulk-' + i, _creationTime: i, userId: 'legacy',
    url: 'https://maps.apple.com', latitude: i % 90, longitude: i % 180,
    insertedDate: '1970-01-01T00:00:00.000Z', displayName: 'Point ' + i,
    ...(i % 2 === 0 ? { altitude: 0 } : {}),
  })) }
  await importSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner')
  input.locations[204].displayName = 'Updated in final batch'
  await importSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner')
  expect((await reconcileSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner')).ok).toBe(true)
  expect(await f.db.select().from(locations)).toHaveLength(205)
  await f.db.insert(locations).values({
    id: deterministicId('locations', 'collision'), userId: f.owner.id,
    url: 'https://maps.apple.com', latitude: 0, longitude: 0,
    insertedDate: new Date(0), displayName: 'Unrelated runtime point',
  })
  input.locations.push({ ...input.locations[204], _id: 'collision' })
  input.privateNotes[0].content = 'Must not be applied'
  await expect(importSnapshot(f.db, testConfig, 'test', input, identities, 'user_import_owner'))
    .rejects.toThrow('Target row collision')
  expect((await f.db.select().from(notes))[0].content).toBe('Retained')
  expect(await f.db.select().from(locations)).toHaveLength(206)
})

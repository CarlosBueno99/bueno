import { afterEach, beforeEach, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { fixture } from '../fixtures'
import { liveResult } from '../../shared/live-results'
import { liveQuery } from '../../server/realtime/queries'
import { notes, users, locations, steamData, spotifyData, jobs, matches } from '../../server/db/schema'

let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => { f = await fixture() })
afterEach(async () => { await f.pg.close() })
async function result(name: string, subject?: string) {
  const [actor] = subject ? await f.db.select().from(users).where(eq(users.clerkUserId, subject)) : []
  const query = liveQuery(name, subject ? { subject, sessionId: 'synthetic' } : null, actor ?? null, 'user_owner')
  const value = await f.pg.query<{ payload: unknown }>(query.sql, query.parameters.map(p => p.value))
  return liveResult(name, value.rows)
}
const route = (name: string) => ({ me: '/api/me', dashboard: '/api/dashboard', notes: '/api/notes', settings: '/api/settings', 'locations-self': '/api/location/history', 'locations-owner': '/api/location/history?target=owner', matches: '/api/cs/mine', jobs: '/api/jobs', 'admin-users': '/api/admin/users' })[name]!

it('matches the REST DTOs for full live snapshots, including order, nulls, dates, provider arrays, and settings flags', async () => {
  const stamp = new Date('2026-01-02T03:04:05.678Z')
  await f.db.insert(notes).values([{ userId: f.owner.id, title: 'Older', content: 'first', accessLevel: 'owner', createdAt: new Date(0), updatedAt: stamp }, { userId: f.editor.id, title: 'Newer', content: 'second', accessLevel: 'viewer', createdAt: stamp, updatedAt: stamp }])
  await f.db.insert(locations).values({ userId: f.owner.id, url: 'https://maps.apple.com', latitude: 0, longitude: 0, altitude: 0, insertedDate: stamp, displayName: 'Synthetic' })
  await f.db.insert(steamData).values({ userId: f.owner.id, recentGames: [], kills: 0, deaths: 1, wins: 2, timePlayed: 3, lastUpdated: stamp })
  await f.db.insert(spotifyData).values({ userId: f.owner.id, topArtists: [], topGenres: [], lastUpdated: stamp })
  await f.db.insert(jobs).values({ userId: f.owner.id, kind: 'steam', createdAt: stamp })
  await f.db.insert(matches).values({ userId: f.owner.id, steamId: '76561198000000000', shareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE', fetchedAt: stamp, matchTime: stamp, kills: 0, deaths: 1, assists: 2, headshots: 3, mvps: 4, score: 5 })
  await f.request('/api/settings', 'user_owner', 'PATCH', { steamApiKey: 'synthetic-key', steamId: '76561198000000000' })
  for (const name of ['me', 'dashboard', 'notes', 'settings', 'locations-self', 'locations-owner', 'matches', 'jobs', 'admin-users']) {
    const rest = await f.request(route(name), 'user_owner')
    expect(rest.status, name).toBe(200)
    const live = await result(name, 'user_owner')
    if (name === 'admin-users') expect(live).toEqual(expect.arrayContaining(await rest.json()))
    else expect(live, name).toEqual(await rest.json())
  }
  expect(await result('dashboard')).toEqual(await (await f.request('/api/dashboard')).json())
  expect(await result('me')).toBeNull()
})

it('evaluates existing query permissions against the current role and owner rather than a captured role', async () => {
  await f.db.insert(notes).values({ userId: f.owner.id, title: 'Editor shared', content: 'private', accessLevel: 'editor' })
  const query = liveQuery('notes', { subject: 'user_editor', sessionId: 'session' }, f.editor, 'user_owner')
  const run = async () => (await f.pg.query(query.sql, query.parameters.map(p => p.value))).rows
  expect(await run()).toHaveLength(1)
  await f.db.update(users).set({ role: 'viewer' }).where(eq(users.id, f.editor.id))
  expect(await run()).toEqual([])
  const locationQuery = liveQuery('locations-owner', { subject: 'user_relative', sessionId: 'session' }, f.relative, 'user_owner')
  await f.db.insert(locations).values({ userId: f.owner.id, url: 'https://maps.apple.com', latitude: 1, longitude: 1, insertedDate: new Date(0), displayName: 'Hidden after downgrade' })
  const runLocations = async () => (await f.pg.query(locationQuery.sql, locationQuery.parameters.map(p => p.value))).rows
  expect(await runLocations()).toHaveLength(1)
  await f.db.update(users).set({ role: 'viewer' }).where(eq(users.id, f.relative.id))
  expect(await runLocations()).toEqual([])
  await f.db.delete(users).where(eq(users.id, f.editor.id))
  expect(await run()).toEqual([])
})

it('denies forbidden resources, keeps credentials out of every query, and binds subjects separately', () => {
  for (const resource of ['notes', 'settings', 'locations-owner', 'matches', 'jobs'])
    expect(() => liveQuery(resource, null, null, 'user_owner')).toThrow('Sign in required')
  expect(() => liveQuery('credentials', null, null, 'user_owner')).toThrow('Unknown live resource')
  const identity = { subject: "user_' OR TRUE --", sessionId: 'session' }
  for (const name of ['me', 'dashboard', 'notes', 'settings', 'matches', 'jobs', 'admin-users', 'locations-self', 'locations-owner']) {
    const query = liveQuery(name, identity, f.owner, 'user_owner')
    expect(query.sql).not.toContain(identity.subject)
    expect(query.parameters[0].value).toBe(identity.subject)
    expect(query.sql).not.toMatch(/integration_credentials|oauth_states|migration_rows|\bs\.steam_api_key\b|refresh_token|youtube_accounts/)
  }
})

import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createClerkClient } from '@clerk/backend'
import { deterministicId } from '../../scripts/migration/transform'

const directory = process.env.REAL_MIGRATION_DIRECTORY
let expected: { ownerId: string; ownerSubject: string; games: any[]; artists: any[]; matches: number; locations: number }
test.beforeAll(async () => {
  if (!directory || !process.env.REAL_DATASET || !process.env.CLERK_SECRET_KEY)
    throw new Error('Protected real-migration configuration is required')
  const identities = JSON.parse(await readFile(`${directory}/identity-evidence.json`, 'utf8'))
  const preflight = JSON.parse(await readFile(`${directory}/preflight.json`, 'utf8'))
  const rows = async (table: string) => (await readFile(`${directory}/export/${table}/documents.jsonl`, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line))
  const steam = (await rows('steamData')).find(row => row.userId === identities.owner.sourceId)
  const spotify = (await rows('spotifyData')).find(row => row.userId === identities.owner.sourceId)
  expected = {
    ownerId: deterministicId('users', identities.owner.sourceId),
    ownerSubject: identities.owner.subject,
    games: steam.recentGames, artists: spotify.topArtists,
    matches: preflight.liveByTable.cs2Matches,
    locations: preflight.liveByTable.locations,
  }
})

test('the deployed public UI and API show the real imported Steam and Spotify snapshots', async ({ page, request }) => {
  const frames: string[] = [], errors: string[] = []
  let electricRequests = 0
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/sync/')) electricRequests++ })
  page.on('websocket', socket => socket.on('framereceived', frame => {
    try {
      const message = JSON.parse(String(frame.payload))
      // Record types only: frames can carry personal data and capabilities.
      frames.push(message.type)
      if (['subscribe_rejected', 'subscription_error', 'connection_error'].includes(message.type)) errors.push(message.type)
    } catch {}
  }))
  await expect.poll(async () => {
    try { return (await request.get('/api/health', { timeout: 15000 })).status() }
    catch { return 0 }
  }, { timeout: 60000, intervals: [1000] }).toBe(200)
  const response = await request.get('/api/dashboard')
  expect(response.status()).toBe(200)
  const data = await response.json()
  expect(data.ownerId).toBe(expected.ownerId)
  expect(data.ownerSteam.recentGames).toEqual(expected.games)
  expect(data.ownerSpotify.topArtists).toEqual(expected.artists)
  expect(data.ownerSteam.recentGames.length).toBeGreaterThan(0)
  expect(data.ownerSpotify.topArtists.length).toBeGreaterThan(0)
  expect((await request.get('/api/location/history?target=owner')).status()).toBe(401)
  expect((await request.get('/api/settings')).status()).toBe(401)
  expect((await request.get('/api/sync/public-steam?offset=-1')).status()).toBe(404)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible()
  await expect(page.getByText(expected.games[0].name, { exact: true }).first()).toBeVisible()
  await expect(page.getByText(expected.artists[0].name, { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Loading data...', { exact: true })).toHaveCount(0)
  await expect.poll(() => frames.filter(type => type === 'baseline_sync_end').length).toBeGreaterThan(0)
  expect(errors).toEqual([])
  expect(electricRequests).toBe(0)
})

test('the verified owner can read imported data and obtain private Neon capabilities', async ({ page, context }) => {
  const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
  const testingToken = (await clerk.testingTokens.createTestingToken()).token
  await context.route(/https:\/\/[^/]+\.clerk\.accounts\.dev\//, async route => {
    const url = new URL(route.request().url())
    url.searchParams.set('__clerk_testing_token', testingToken)
    await route.continue({ url: url.toString() })
  })
  await page.goto('/')
  await page.waitForFunction(() => (window as any).Clerk?.loaded === true)
  const ticket = await clerk.signInTokens.createSignInToken({ userId: expected.ownerSubject, expiresInSeconds: 60 })
  await page.evaluate(async token => {
    const clerk = (window as any).Clerk
    const result = await clerk.client.signIn.create({ strategy: 'ticket', ticket: token })
    if (result.status !== 'complete') throw new Error('Owner sign-in did not complete')
    await clerk.setActive({ session: result.createdSessionId })
  }, ticket.token)
  const sessionId = await page.evaluate(() => (window as any).Clerk.session.id)
  try {
    const read = (path: string) => page.evaluate(async path => {
      const token = await (window as any).Clerk.session.getToken()
      const response = await fetch(path, { headers: { authorization: `Bearer ${token}` } })
      return { status: response.status, data: await response.json() }
    }, path)
    const me = await read('/api/me')
    expect(me.status).toBe(200)
    expect(me.data._id).toBe(expected.ownerId)
    expect(me.data.role).toBe('owner')
    const matches = await read('/api/cs/mine')
    expect(matches.status).toBe(200)
    expect(matches.data.length).toBe(expected.matches)
    const locations = await read('/api/location/history?target=owner')
    expect(locations.status).toBe(200)
    expect(locations.data.length).toBe(expected.locations)
    expect(locations.data.every((point: any) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude))).toBe(true)
    const settings = await read('/api/settings')
    expect(settings.status).toBe(200)
    expect(settings.data.hasSteamApiKey).toBe(true)
    expect(settings.data.isConnected).toBe(true)
    expect(settings.data.steamApiKey).toBeUndefined()
    expect(settings.data.spotifyRefreshToken).toBeUndefined()
    for (const resource of ['me', 'notes', 'settings', 'locations-owner', 'matches', 'jobs', 'admin-users']) {
      const capability = await read(`/api/live/${resource}`)
      expect(capability.status, resource).toBe(200)
    }
  } finally {
    await clerk.sessions.revokeSession(sessionId)
  }
})

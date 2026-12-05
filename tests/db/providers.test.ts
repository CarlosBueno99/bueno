import { afterEach, beforeEach, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { fixture, testConfig } from '../fixtures'
import {
  saveSpotifyToken,
  saveSettings,
  readCredential,
} from '../../server/services/settings'
import {
  refreshSpotify,
  createNowPlayingReader,
} from '../../server/services/spotify'
import { refreshSteam } from '../../server/services/steam'
import { runCs2 } from '../../server/services/cs2'
import { scheduleDueJobs } from '../../server/jobs/scheduler'
import {
  spotifyData,
  steamData,
  matches,
  websiteSettings,
  jobs,
} from '../../server/db/schema'
let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  f = await fixture()
})
afterEach(async () => {
  await f.pg.close()
})
const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
it('preserves last good Spotify data on failure and persists token rotations', async () => {
  await saveSpotifyToken(f.db, testConfig, f.owner.id, 'refresh')
  await f.db.insert(spotifyData).values({
    userId: f.owner.id,
    topArtists: [],
    topGenres: [],
    recentlyPlayedTracks: [
      {
        name: 'Previous',
        artists: [],
        album: 'x',
        imageUrl: '',
        playedAt: new Date(0).toISOString(),
      },
    ],
    lastUpdated: new Date(0),
  })
  const failure = (async (url: any) =>
    String(url).includes('api/token')
      ? json({ access_token: 'access', refresh_token: 'rotated' })
      : json({}, 403)) as typeof fetch
  await expect(
    refreshSpotify(f.db, testConfig, f.owner.id, failure),
  ).rejects.toThrow('403')
  expect((await f.db.select().from(spotifyData))[0].lastUpdated.getTime()).toBe(
    0,
  )
  expect(
    await readCredential(f.db, testConfig, f.owner.id, 'spotifyRefreshToken'),
  ).toBe('rotated')
  const success = (async (url: any) =>
    String(url).includes('api/token')
      ? json({ access_token: 'access' })
      : String(url).includes('top/artists')
        ? json({
            items: [
              {
                id: 'a',
                name: 'Artist',
                genres: ['rock'],
                popularity: 50,
                images: [],
              },
            ],
          })
        : json({}, 403)) as typeof fetch
  await refreshSpotify(f.db, testConfig, f.owner.id, success)
  expect(
    (await f.db.select().from(spotifyData))[0].recentlyPlayedTracks?.[0].name,
  ).toBe('Previous')
})
it('deduplicates currently-playing upstream calls and handles 204', async () => {
  await saveSpotifyToken(f.db, testConfig, f.owner.id, 'refresh')
  let calls = 0
  const read = createNowPlayingReader(f.db, testConfig, (async (url: any) => {
    calls++
    return String(url).includes('api/token')
      ? json({ access_token: 'access' })
      : new Response(null, { status: 204 })
  }) as typeof fetch)
  expect(await Promise.all([read(f.owner.id), read(f.owner.id)])).toEqual([
    null,
    null,
  ])
  expect(calls).toBe(2)
})
it('keeps Steam optional counters on an unavailable stats response and accepts zero games', async () => {
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key',
    steamId: '76561198000000000',
  })
  await f.db.insert(steamData).values({
    userId: f.owner.id,
    recentGames: [],
    kills: 1,
    deaths: 2,
    timePlayed: 3,
    wins: 4,
    lastUpdated: new Date(0),
  })
  await refreshSteam(f.db, testConfig, f.owner.id, (async () =>
    json({ response: {} })) as typeof fetch)
  expect((await f.db.select().from(steamData))[0]).toMatchObject({
    recentGames: [],
    kills: 1,
    timePlayed: 3,
  })
})
it('persists partial CS2 results/cursor atomically and retries stable archive identities', async () => {
  const start = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    next = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-FFFFF'
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key',
    steamId: '76561198000000000',
    lastShareCode: start,
    shareCodeAuthToken: 'auth',
  })
  let calls = 0,
    failArchive = true
  const adapters = {
    fetcher: (async () =>
      ++calls === 1
        ? json({ result: { nextcode: next } })
        : json({ result: { nextcode: 'n/a' } })) as typeof fetch,
    enrich: async (codes: string[]) =>
      codes.map((shareCode) => ({
        shareCode,
        demoUrl: 'http://replay123.valve.net/730/1.dem.bz2',
        matchId: '123',
      })),
    archive: async (steamId: string, code: string) => {
      if (failArchive) throw new Error('fail')
      return `s3://bucket/${steamId}/${code}.dem.bz2`
    },
  }
  await expect(
    runCs2(f.db, testConfig, f.owner.id, undefined, adapters),
  ).rejects.toThrow('archives failed')
  expect((await f.db.select().from(websiteSettings))[0].lastShareCode).toBe(
    next,
  )
  expect((await f.db.select().from(matches))[0]).toMatchObject({
    shareCode: next,
    archiveStatus: 'failed',
  })
  failArchive = false
  await runCs2(f.db, testConfig, f.owner.id, undefined, adapters)
  expect(await f.db.select().from(matches)).toHaveLength(1)
  expect((await f.db.select().from(matches))[0]).toMatchObject({
    shareCode: next,
    archiveStatus: 'archived',
  })
})
it('retains each match’s Steam identity and does not overwrite a concurrent cursor edit', async () => {
  const start = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    next = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-FFFFF',
    edited = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-GGGGG',
    oldCode = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-HHHHH'
  const current = '76561198000000000',
    previous = '76561198000000001'
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key',
    steamId: current,
    lastShareCode: start,
    shareCodeAuthToken: 'auth',
  })
  await f.db.insert(matches).values({
    userId: f.owner.id,
    steamId: previous,
    shareCode: oldCode,
    fetchedAt: new Date(0),
    demoUrlStatus: 'pending',
  })
  const enriched: Record<string, string> = {},
    archived: Record<string, string> = {}
  let calls = 0
  await runCs2(f.db, testConfig, f.owner.id, undefined, {
    fetcher: (async () => {
      if (++calls === 1) {
        await saveSettings(f.db, testConfig, f.owner.id, {
          lastShareCode: edited,
        })
        return json({ result: { nextcode: next } })
      }
      return json({ result: { nextcode: 'n/a' } })
    }) as typeof fetch,
    enrich: async (codes, steamId) =>
      codes.map((shareCode) => {
        enriched[shareCode] = steamId
        return {
          shareCode,
          demoUrl: 'http://replay123.valve.net/730/1.dem.bz2',
        }
      }),
    archive: async (steamId, code) => {
      archived[code] = steamId
      return `s3://bucket/${steamId}/${code}.dem.bz2`
    },
  })
  expect(enriched).toEqual({ [oldCode]: previous, [next]: current })
  expect(archived).toEqual(enriched)
  expect((await f.db.select().from(websiteSettings))[0].lastShareCode).toBe(
    edited,
  )
})
it('enriches matches without calling S3 when archival is disabled and resumes later', async () => {
  const shareCode = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE'
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key', steamId: '76561198000000000',
  })
  let archiveCalls = 0
  const adapters = {
    enrich: async () => [{ shareCode, demoUrl: 'http://replay123.valve.net/730/1.dem.bz2', matchId: '123' }],
    archive: async () => { archiveCalls++; return 's3://bucket/replay.dem.bz2' },
  }
  await expect(runCs2(f.db, { ...testConfig, cs2ArchiveEnabled: false }, f.owner.id, shareCode, adapters))
    .resolves.toMatchObject({ archived: 0, processed: 1 })
  expect(archiveCalls).toBe(0)
  expect((await f.db.select().from(matches))[0]).toMatchObject({
    matchId: '123', demoUrlStatus: 'available', archiveStatus: 'pending', s3ObjectKey: null,
  })
  await runCs2(f.db, testConfig, f.owner.id, shareCode, adapters)
  expect(archiveCalls).toBe(1)
  expect((await f.db.select().from(matches))[0].archiveStatus).toBe('archived')
})
it('schedules imported match history without a manual cursor and publishes download URLs without storage', async () => {
  const steamId = '76561198000000000',
    previous = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    next = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-FFFFF',
    unrelated = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-GGGGG'
  const config = { ...testConfig, cs2ArchiveEnabled: false }
  await saveSettings(f.db, config, f.owner.id, {
    steamApiKey: 'key', steamId, shareCodeAuthToken: 'auth',
  })
  await f.db.insert(matches).values([
    { userId: f.owner.id, steamId, shareCode: previous, fetchedAt: new Date(0), matchTime: new Date(1000) },
    // A later import timestamp must not win over the actual match time.
    { userId: f.owner.id, steamId, shareCode: unrelated, fetchedAt: new Date(2000), matchTime: new Date(0) },
    { userId: f.editor.id, steamId, shareCode: unrelated, fetchedAt: new Date(3000) },
    { userId: f.owner.id, steamId: '76561198000000001', shareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-HHHHH', fetchedAt: new Date(4000) },
  ])
  await scheduleDueJobs(f.db, config, 0)
  const [job] = await f.db.select().from(jobs).where(eq(jobs.kind, 'cs2'))
  expect(job?.userId).toBe(f.owner.id)
  const cursors: string[] = []
  await runCs2(f.db, config, job.userId, undefined, {
    fetcher: (async (url) => {
      cursors.push(new URL(String(url)).searchParams.get('knowncode')!)
      return json({ result: { nextcode: cursors.length === 1 ? next : 'n/a' } })
    }) as typeof fetch,
    enrich: async (codes) => codes.map((shareCode) => ({
      shareCode, demoUrl: 'http://replay123.valve.net/730/1.dem.bz2',
    })),
    archive: async () => { throw new Error('External Python downloader owns storage') },
  })
  expect(cursors).toEqual([previous, next])
  const [row] = await f.db.select().from(matches).where(eq(matches.shareCode, next))
  expect(row).toMatchObject({ demoUrl: 'http://replay123.valve.net/730/1.dem.bz2', demoUrlStatus: 'available', archiveStatus: 'pending', s3ObjectKey: null })
  expect((await f.db.select().from(websiteSettings))[0].lastShareCode).toBe(next)
})
it('requires a matching owned history cursor and preserves an edit while seeding it', async () => {
  const steamId = '76561198000000000',
    previous = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    next = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-FFFFF',
    edited = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-GGGGG'
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key', steamId, shareCodeAuthToken: 'auth',
  })
  await f.db.insert(matches).values([
    { userId: f.editor.id, steamId, shareCode: previous, fetchedAt: new Date() },
    { userId: f.owner.id, steamId: '76561198000000001', shareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-HHHHH', fetchedAt: new Date() },
  ])
  await expect(runCs2(f.db, testConfig, f.owner.id)).rejects.toThrow('starting share code')
  await f.db.insert(matches).values({ userId: f.owner.id, steamId, shareCode: previous, fetchedAt: new Date() })
  let calls = 0
  await runCs2(f.db, { ...testConfig, cs2ArchiveEnabled: false }, f.owner.id, undefined, {
    fetcher: (async () => {
      if (++calls === 1) {
        await saveSettings(f.db, testConfig, f.owner.id, { lastShareCode: edited })
        return json({ result: { nextcode: next } })
      }
      return json({ result: { nextcode: 'n/a' } })
    }) as typeof fetch,
    enrich: async () => [],
  })
  expect((await f.db.select().from(websiteSettings))[0].lastShareCode).toBe(edited)
})
it('reports stale discovery inputs before logging in to the coordinator', async () => {
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key', steamId: '76561198000000000', shareCodeAuthToken: 'auth',
    lastShareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
  })
  await f.db.insert(matches).values({
    userId: f.owner.id, steamId: '76561198000000000',
    shareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE', fetchedAt: new Date(),
  })
  for (const [status, message] of [[412, 'recent share code'], [403, 'authentication code was rejected']] as const) {
    await expect(runCs2(f.db, testConfig, f.owner.id, undefined, {
      fetcher: (async () => json({}, status)) as typeof fetch,
      enrich: async () => { throw new Error('Coordinator should not be contacted') },
    })).rejects.toThrow(message)
  }
})
it('targets a manual share code and recovers saved archive work without requiring GC again', async () => {
  const requested = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    old = 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-FFFFF',
    steamId = '76561198000000000'
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key',
    steamId,
  })
  await f.db
    .insert(matches)
    .values({
      userId: f.owner.id,
      steamId,
      shareCode: old,
      fetchedAt: new Date(0),
      demoUrlStatus: 'pending',
    })
  let enriched: string[] = []
  await expect(
    runCs2(f.db, testConfig, f.owner.id, requested, {
      enrich: async (codes) => {
        enriched = codes
        return codes.map((shareCode) => ({
          shareCode,
          demoUrl: 'http://replay123.valve.net/730/1.dem.bz2',
        }))
      },
      archive: async () => {
        throw new Error('Upload result was not committed')
      },
    }),
  ).rejects.toThrow('archives failed')
  expect(enriched).toEqual([requested])
  await runCs2(f.db, testConfig, f.owner.id, requested, {
    enrich: async () => {
      throw new Error('Coordinator currently unavailable')
    },
    archive: async (id, code) => `s3://bucket/${id}/${code}.dem.bz2`,
  })
  const rows = await f.db.select().from(matches)
  expect(rows.find((row) => row.shareCode === requested)?.archiveStatus).toBe(
    'archived',
  )
  expect(rows.find((row) => row.shareCode === old)?.demoUrlStatus).toBe(
    'pending',
  )
})
it('reuses Spotify access tokens and only persists real refresh-token rotations', async () => {
  await saveSpotifyToken(f.db, testConfig, f.owner.id, 'refresh')
  const before = (await f.db.select().from(websiteSettings))[0].updatedAt
  let exchanges = 0
  const fetcher = (async (url: any) => {
    if (String(url).includes('api/token')) {
      exchanges++
      return json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })
    }
    return json({ items: [] })
  }) as typeof fetch
  await refreshSpotify(f.db, testConfig, f.owner.id, fetcher)
  await refreshSpotify(f.db, testConfig, f.owner.id, fetcher)
  expect(exchanges).toBe(1)
  // Returning the same refresh token is not a rotation, so settings stay put.
  expect((await f.db.select().from(websiteSettings))[0].updatedAt).toEqual(before)
  // Reconnecting with a new refresh token invalidates the cached access token.
  await saveSpotifyToken(f.db, testConfig, f.owner.id, 'reconnected')
  await refreshSpotify(f.db, testConfig, f.owner.id, fetcher)
  expect(exchanges).toBe(2)
})
it('stops re-enriching missing demos except a daily retry within their first month', async () => {
  const steamId = '76561198000000000',
    code = (n: number) => `CSGO-AAAAA-BBBBB-CCCCC-DDDDD-${'EFGHJ'[n].repeat(5)}`
  await saveSettings(f.db, testConfig, f.owner.id, {
    steamApiKey: 'key',
    steamId,
    lastShareCode: code(4),
    shareCodeAuthToken: 'auth',
  })
  const day = 86400000,
    now = Date.now()
  await f.db.insert(matches).values([
    // Checked an hour ago: wait for tomorrow.
    { userId: f.owner.id, steamId, shareCode: code(0), fetchedAt: new Date(now - day), demoUrlStatus: 'missing', demoUrlLastAttemptAt: new Date(now - 3600000) },
    // Checked two days ago, still recent: retry.
    { userId: f.owner.id, steamId, shareCode: code(1), fetchedAt: new Date(now - 3 * day), demoUrlStatus: 'missing', demoUrlLastAttemptAt: new Date(now - 2 * day) },
    // Older than a month: Valve has expired it, give up.
    { userId: f.owner.id, steamId, shareCode: code(2), fetchedAt: new Date(now - 40 * day), demoUrlStatus: 'missing', demoUrlLastAttemptAt: new Date(now - 2 * day) },
    { userId: f.owner.id, steamId, shareCode: code(3), fetchedAt: new Date(now), demoUrlStatus: 'pending' },
  ])
  let enriched: string[] = []
  await runCs2(f.db, testConfig, f.owner.id, undefined, {
    fetcher: (async () => json({ result: { nextcode: 'n/a' } })) as typeof fetch,
    enrich: async (codes) => {
      enriched = codes
      return []
    },
  })
  expect(enriched.sort()).toEqual([code(1), code(3)].sort())
})

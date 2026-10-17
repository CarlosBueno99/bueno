import { afterEach, expect, it } from 'vitest'
import { fixture, testConfig } from '../fixtures'
import { fakeYoutube, channelId, type FakeChannel } from '../youtube-fake'
import {
  planSync,
  runYoutubeSync,
  saveYoutubeAccount,
  nextQuotaReset,
} from '../../server/services/youtube'
import { jobs, youtubeSyncs } from '../../server/db/schema'
import { enqueue } from '../../server/jobs/queue'
import { scheduleDueJobs } from '../../server/jobs/scheduler'
import type {
  YoutubeExistingPolicy,
  YoutubeSyncMode,
} from '../../shared/contracts'
let f: Awaited<ReturnType<typeof fixture>>
afterEach(async () => {
  await f?.pg.close()
})
const playlist = (id: string, title: string, items: string[], privacy = 'private') => ({
  id,
  title,
  description: `${title} description`,
  privacy,
  items,
})
function channels(): Record<string, FakeChannel> {
  return {
    A: {
      id: channelId('A'),
      title: 'Alpha',
      playlists: [
        playlist('a1', 'Mix', ['v1', 'v2', 'v2']),
        playlist('a2', 'Gym', ['v3', 'gone1']),
        playlist('a3', 'Chill', ['v4'], 'public'),
      ],
    },
    B: {
      id: channelId('B'),
      title: 'Beta',
      playlists: [
        playlist('b1', 'mix', ['v1', 'v9']),
        playlist('b2', 'Podcasts', ['v8']),
      ],
    },
  }
}
async function setup(
  mode: YoutubeSyncMode,
  policy: YoutubeExistingPolicy = 'keep',
  sourceKind: 'oauth' | 'api_key' = 'oauth',
) {
  const yt = fakeYoutube(channels())
  f = await fixture(yt.fetcher)
  const source = await saveYoutubeAccount(
    f.db,
    testConfig,
    f.owner.id,
    sourceKind,
    { id: channelId('A'), title: 'Alpha' },
    sourceKind === 'oauth' ? 'refresh-A' : 'good-key',
  )
  const target = await saveYoutubeAccount(
    f.db,
    testConfig,
    f.owner.id,
    'oauth',
    { id: channelId('B'), title: 'Beta' },
    'refresh-B',
  )
  const [sync] = await f.db
    .insert(youtubeSyncs)
    .values({
      userId: f.owner.id,
      sourceAccountId: source.id,
      targetAccountId: target.id,
      mode,
      existingPolicy: policy,
    })
    .returning()
  const job = (await enqueue(f.db, f.owner.id, 'youtube'))!
  const run = (options: Parameters<typeof runYoutubeSync>[3] = {}) =>
    runYoutubeSync(f.db, testConfig, job, {
      fetcher: yt.fetcher,
      now: () => Date.parse('2026-10-14T12:00:00Z'),
      ...options,
    })
  const read = async () =>
    (await f.db.select().from(youtubeSyncs)).find((s) => s.id === sync.id)!
  const titles = (name: 'A' | 'B') =>
    yt.channels[name].playlists.map((p) => p.title).sort()
  const items = (name: 'A' | 'B', title: string) =>
    yt.channels[name].playlists.find((p) => p.title === title)?.items
  return { yt, run, read, titles, items, job }
}
it('plans one-way renames case-insensitively and keeps names unique', () => {
  const steps = planSync(
    'one_way',
    'keep',
    [{ id: 's', title: 'Mix', description: '', privacy: 'private' }],
    [
      { id: 't1', title: 'MIX ', description: '', privacy: 'private' },
      { id: 't2', title: 'Mix (before sync 2026-10-14)', description: '', privacy: 'private' },
      { id: 't3', title: 'Other', description: '', privacy: 'private' },
    ],
    '2026-10-14',
  )
  expect(steps.filter((s) => s.op === 'rename')).toEqual([
    { op: 'rename', playlistId: 't1', from: 'MIX ', to: 'MIX (before sync 2026-10-14) 2' },
  ])
  expect(steps.at(-1)).toMatchObject({ op: 'copy', from: 'source', playlistId: 's' })
  expect(steps.find((s) => s.op === 'copy')).not.toHaveProperty('targetPlaylistId')
})
it('full sync unions both accounts, merges same names, and removes nothing', async () => {
  const { run, read, titles, items } = await setup('full')
  expect(await run()).toMatchObject({ created: 3, skipped: 1 })
  expect((await read()).state).toBe('succeeded')
  expect(titles('A')).toEqual(['Chill', 'Gym', 'Mix', 'Podcasts'])
  expect(titles('B')).toEqual(['Chill', 'Gym', 'Podcasts', 'mix'])
  // Merged both ways; repeated videos preserved, unavailable ones skipped.
  expect(items('B', 'mix')!.sort()).toEqual(['v1', 'v2', 'v2', 'v9'])
  expect(items('A', 'Mix')!.sort()).toEqual(['v1', 'v2', 'v2', 'v9'])
  expect(items('B', 'Gym')).toEqual(['v3'])
  expect(items('A', 'Podcasts')).toEqual(['v8'])
})
it('one-way keep renames colliding receiving playlists and leaves the rest', async () => {
  const { run, read, titles, items, yt } = await setup('one_way', 'keep')
  await run()
  expect((await read()).state).toBe('succeeded')
  expect(titles('B')).toEqual([
    'Chill',
    'Gym',
    'Mix',
    'Podcasts',
    'mix (before sync 2026-10-14)',
  ])
  expect(items('B', 'Mix')).toEqual(['v1', 'v2', 'v2'])
  expect(items('B', 'mix (before sync 2026-10-14)')).toEqual(['v1', 'v9'])
  // Renaming keeps the description, and the source account is untouched.
  expect(
    yt.channels.B.playlists.find((p) => p.id === 'b1')!.description,
  ).toBe('mix description')
  expect(titles('A')).toEqual(['Chill', 'Gym', 'Mix'])
})
it('one-way delete replaces every receiving playlist', async () => {
  const { run, titles, items } = await setup('one_way', 'delete')
  expect(await run()).toMatchObject({ deleted: 2, created: 3 })
  expect(titles('B')).toEqual(['Chill', 'Gym', 'Mix'])
  expect(items('B', 'Chill')).toEqual(['v4'])
})
it('reads a public source through an API key', async () => {
  const { run, titles } = await setup('one_way', 'keep', 'api_key')
  await run()
  // Only public playlists are visible to an API key.
  expect(titles('B')).toEqual(['Chill', 'Podcasts', 'mix'])
})
it('pauses on quota exhaustion and resumes after reset without duplicates', async () => {
  const { run, read, yt, items, titles } = await setup('one_way', 'keep')
  yt.state.quota = 12
  expect(await run()).toMatchObject({ quotaPaused: 1 })
  const paused = await read()
  expect(paused.state).toBe('waiting_quota')
  expect(paused.resumeAt).toEqual(nextQuotaReset(Date.parse('2026-10-14T12:00:00Z')))
  expect(paused.resumeAt!.toISOString()).toBe('2026-10-15T08:05:00.000Z')
  expect(await run()).toEqual({ waiting: 1 })
  yt.state.quota = Infinity
  await run({ now: () => Date.parse('2026-10-15T09:00:00Z') })
  expect((await read()).state).toBe('succeeded')
  expect(titles('B').filter((t) => t === 'Mix')).toHaveLength(1)
  expect(items('B', 'Mix')).toEqual(['v1', 'v2', 'v2'])
})
it('retries a short rate limit within a minute instead of waiting a day', async () => {
  const { run, read, yt } = await setup('full')
  yt.state.rateLimited = 1
  expect(await run()).toMatchObject({ quotaPaused: 1 })
  const paused = await read()
  expect(paused.state).toBe('waiting_quota')
  expect(paused.resumeAt!.toISOString()).toBe('2026-10-14T12:01:00.000Z')
  await run({ now: () => Date.parse('2026-10-14T12:02:00Z') })
  expect((await read()).state).toBe('succeeded')
})
it('hands remaining work to the next batch when over its time budget', async () => {
  const { run, read, items } = await setup('full')
  let clock = 0
  const result = await run({ now: () => (clock += 1000), budgetMs: 5000 })
  expect(result).toMatchObject({ continued: 1 })
  expect((await read()).state).toBe('pending')
  // The scheduler picks continuing syncs back up once the batch's job ends.
  await f.db.delete(jobs)
  await scheduleDueJobs(f.db, testConfig)
  expect((await f.db.select().from(jobs)).map((j) => j.kind)).toContain('youtube')
  await run()
  expect((await read()).state).toBe('succeeded')
  expect(items('B', 'mix')!.sort()).toEqual(['v1', 'v2', 'v2', 'v9'])
})
it('stops at the next checkpoint when the sync is cancelled', async () => {
  const { run, read } = await setup('full')
  await f.db.update(youtubeSyncs).set({ state: 'failed', error: 'Cancelled' })
  expect(await run()).toEqual({})
  expect((await read()).error).toBe('Cancelled')
})
it('adopts a playlist created just before an interrupted run instead of duplicating it', async () => {
  const { run, read, yt, titles, items } = await setup('full')
  let crashed = false
  // The create reaches YouTube, but the run dies before recording the new id.
  const crashing = (async (input: any, init?: RequestInit) => {
    const response = await yt.fetcher(input, init)
    if (!crashed && init?.method === 'POST' && new URL(String(input)).pathname.endsWith('/playlists')) {
      crashed = true
      throw new Error('connection lost')
    }
    return response
  }) as typeof fetch
  await expect(run({ fetcher: crashing })).rejects.toThrow('connection lost')
  expect((await read()).state).toBe('pending')
  await run()
  expect((await read()).state).toBe('succeeded')
  expect(titles('A')).toEqual(['Chill', 'Gym', 'Mix', 'Podcasts'])
  expect(titles('B')).toEqual(['Chill', 'Gym', 'Podcasts', 'mix'])
  expect(items('B', 'Gym')).toEqual(['v3'])
})

import { afterEach, expect, it } from 'vitest'
import { fixture } from '../fixtures'
import { fakeYoutube, channelId } from '../youtube-fake'
import { jobs, oauthStates, youtubeAccounts } from '../../server/db/schema'
let f: Awaited<ReturnType<typeof fixture>>
afterEach(async () => {
  await f.pg.close()
})
async function setup() {
  const yt = fakeYoutube({
    A: { id: channelId('A'), title: 'Alpha', playlists: [] },
    B: { id: channelId('B'), title: 'Beta', playlists: [] },
  })
  f = await fixture(yt.fetcher)
  const signIn = async (name: string) => {
    const start = await f.request('/api/youtube/connect', 'user_owner', 'POST', {}),
      url = new URL((await start.json()).url),
      state = url.searchParams.get('state')!,
      cookie = start.headers.get('set-cookie')!.split(';')[0]
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('scope')).toBe(
      'https://www.googleapis.com/auth/youtube',
    )
    return f.request(
      `/api/youtube-callback?code=code-${name}&state=${state}`,
      undefined,
      'GET',
      undefined,
      { cookie },
    )
  }
  return { yt, signIn }
}
it('connects several Google accounts without exposing their tokens', async () => {
  const { signIn } = await setup()
  expect((await signIn('A')).headers.get('location')).toBe(
    'http://localhost:5173/youtube?youtube=connected',
  )
  await signIn('B')
  // Reconnecting the same channel updates it instead of duplicating it.
  await signIn('A')
  expect(await f.db.select().from(oauthStates)).toEqual([])
  const response = await f.request('/api/youtube/accounts', 'user_owner'),
    text = await response.text()
  expect(JSON.parse(text).map((a: any) => a.channelTitle)).toEqual([
    'Alpha',
    'Beta',
  ])
  expect(text).not.toContain('refresh-')
  expect((await f.db.select().from(youtubeAccounts))[0].credential).not.toContain(
    'refresh-A',
  )
})
it('rejects callbacks without the browser-bound state cookie', async () => {
  await setup()
  const start = await f.request('/api/youtube/connect', 'user_owner', 'POST', {}),
    state = new URL((await start.json()).url).searchParams.get('state')!
  const callback = await f.request(`/api/youtube-callback?code=code-A&state=${state}`)
  expect(callback.headers.get('location')).toContain('error=youtube_auth_failed')
  expect(await f.db.select().from(youtubeAccounts)).toEqual([])
})
it('is limited to admins', async () => {
  await setup()
  expect((await f.request('/api/youtube/accounts', 'user_editor')).status).toBe(403)
  expect((await f.request('/api/youtube/connect', 'user_viewer', 'POST', {})).status).toBe(403)
  expect((await f.request('/api/youtube/accounts')).status).toBe(401)
})
it('validates API keys and only allows them as a one-way source', async () => {
  const { signIn } = await setup()
  expect(
    (
      await f.request('/api/youtube/api-key', 'user_owner', 'POST', {
        apiKey: 'bad-key',
        channel: '@Alpha',
      })
    ).status,
  ).toBe(422)
  const keyed = await (
    await f.request('/api/youtube/api-key', 'user_owner', 'POST', {
      apiKey: 'good-key',
      channel: '@Alpha',
    })
  ).json()
  expect(keyed).toMatchObject({ kind: 'api_key', channelTitle: 'Alpha' })
  await signIn('B')
  const [, beta] = await (await f.request('/api/youtube/accounts', 'user_owner')).json()
  const start = (body: object) =>
    f.request('/api/youtube/syncs', 'user_owner', 'POST', body)
  expect(
    (await start({ sourceAccountId: beta._id, targetAccountId: keyed._id, mode: 'one_way' })).status,
  ).toBe(422)
  expect(
    (await start({ sourceAccountId: keyed._id, targetAccountId: beta._id, mode: 'full' })).status,
  ).toBe(422)
  const created = await start({
    sourceAccountId: keyed._id,
    targetAccountId: beta._id,
    mode: 'one_way',
  })
  expect(created.status).toBe(202)
  expect((await f.db.select().from(jobs)).map((j) => j.kind)).toEqual(['youtube'])
  // Only one sync at a time, and its accounts cannot be removed mid-run.
  expect(
    (await start({ sourceAccountId: keyed._id, targetAccountId: beta._id, mode: 'one_way' })).status,
  ).toBe(409)
  expect(
    (await f.request(`/api/youtube/accounts/${beta._id}`, 'user_owner', 'DELETE')).status,
  ).toBe(409)
  const sync = await created.json()
  expect(
    (await f.request(`/api/youtube/syncs/${sync._id}/cancel`, 'user_owner', 'POST', {})).status,
  ).toBe(200)
  expect(
    (await f.request(`/api/youtube/accounts/${beta._id}`, 'user_owner', 'DELETE')).status,
  ).toBe(200)
})
it('requires typing the receiving channel name before deleting its playlists', async () => {
  const { signIn } = await setup()
  await signIn('A')
  await signIn('B')
  const [alpha, beta] = await (await f.request('/api/youtube/accounts', 'user_owner')).json()
  const body = {
    sourceAccountId: alpha._id,
    targetAccountId: beta._id,
    mode: 'one_way',
    existingPolicy: 'delete',
  }
  const refused = await f.request('/api/youtube/syncs', 'user_owner', 'POST', body)
  expect(refused.status).toBe(422)
  expect((await refused.json()).error).toContain('Beta')
  expect(
    (
      await f.request('/api/youtube/syncs', 'user_owner', 'POST', {
        ...body,
        confirmDelete: 'Beta',
      })
    ).status,
  ).toBe(202)
  const preview = await f.request('/api/youtube/syncs/preview', 'user_owner', 'POST', body)
  expect(await preview.json()).toEqual({ steps: [] })
})

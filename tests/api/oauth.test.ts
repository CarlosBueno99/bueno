import { afterEach, expect, it } from 'vitest'
import { fixture } from '../fixtures'
import { oauthStates } from '../../server/db/schema'
let f: Awaited<ReturnType<typeof fixture>>
afterEach(async () => {
  await f.pg.close()
})
it('requires browser-bound single-use state, persists token, and uses fixed redirects', async () => {
  let calls = 0
  f = await fixture((async () => {
    calls++
    return new Response(
      JSON.stringify({ refresh_token: 'synthetic-refresh' }),
      { headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch)
  const start = await f.request(
      '/api/spotify/connect',
      'user_owner',
      'POST',
      {},
    ),
    body = await start.json(),
    url = new URL(body.url),
    state = url.searchParams.get('state')!,
    cookie = start.headers.get('set-cookie')!.split(';')[0]
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  expect(
    (
      await f.request(
        `/api/spotify-callback?code=code&state=${state}`,
        undefined,
        'GET',
        undefined,
        { 'x-forwarded-host': 'evil.test' },
      )
    ).headers.get('location'),
  ).toBe('http://localhost:5173/admin?error=spotify_auth_failed')
  expect(calls).toBe(0)
  const callback = await f.request(
    `/api/spotify-callback?code=code&state=${state}`,
    undefined,
    'GET',
    undefined,
    { cookie },
  )
  expect(callback.headers.get('location')).toBe(
    'http://localhost:5173/admin?spotify=connected',
  )
  expect(calls).toBe(1)
  expect(await f.db.select().from(oauthStates)).toEqual([])
  expect(
    (
      await f.request(
        `/api/spotify-callback?code=code&state=${state}`,
        undefined,
        'GET',
        undefined,
        { cookie },
      )
    ).headers.get('location'),
  ).toContain('error=')
  expect(calls).toBe(1)
  const settings = await (await f.request('/api/settings', 'user_owner')).json()
  expect(settings.isConnected).toBe(true)
  expect(JSON.stringify(settings)).not.toContain('synthetic-refresh')
})
it('binds state to its issuing provider and prunes abandoned states', async () => {
  let calls = 0
  f = await fixture((async () => {
    calls++
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch)
  const start = await f.request('/api/spotify/connect', 'user_owner', 'POST', {}),
    state = new URL((await start.json()).url).searchParams.get('state')!,
    spotifyCookie = start.headers.get('set-cookie')!.split(';')[0]
  // Replaying a Spotify state, with a matching cookie, at the YouTube callback.
  const crossed = await f.request(
    `/api/youtube-callback?code=code&state=${state}`,
    undefined,
    'GET',
    undefined,
    { cookie: spotifyCookie.replace('bueno_spotify_state', 'bueno_youtube_state') },
  )
  expect(crossed.headers.get('location')).toContain('error=')
  expect(calls).toBe(0)
  const [issued] = await f.db.select().from(oauthStates)
  expect(issued.provider).toBe('spotify')
  await f.db.update(oauthStates).set({ expiresAt: new Date(Date.now() - 1000) })
  await f.request('/api/youtube/connect', 'user_owner', 'POST', {})
  const remaining = await f.db.select().from(oauthStates)
  expect(remaining.map((row) => row.provider)).toEqual(['youtube'])
})

// In-memory stand-in for the Google token endpoint and YouTube Data API v3.
export interface FakePlaylist {
  id: string
  title: string
  description: string
  privacy: string
  items: string[]
}
export interface FakeChannel {
  id: string
  title: string
  playlists: FakePlaylist[]
}
export function fakeYoutube(channels: Record<string, FakeChannel>) {
  // Tokens: refresh token "refresh-X" yields access token "access-X" for channel X.
  const state = { quota: Infinity, rateLimited: 0, calls: [] as string[], nextId: 1 }
  const json = (data: unknown, status = 200) =>
    new Response(data === undefined ? null : JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  const error = (status: number, reason: string) =>
    json({ error: { code: status, errors: [{ reason }] } }, status)
  const byPlaylist = (id: string) => {
    for (const channel of Object.values(channels)) {
      const playlist = channel.playlists.find((p) => p.id === id)
      if (playlist) return { channel, playlist }
    }
  }
  const fetcher = (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input)),
      method = init?.method ?? 'GET'
    state.calls.push(`${method} ${url.pathname}`)
    if (url.hostname === 'oauth2.googleapis.com') {
      const body = new URLSearchParams(String(init?.body)),
        grant =
          body.get('grant_type') === 'authorization_code'
            ? body.get('code')!
            : body.get('refresh_token')!
      const name = grant.replace(/^(refresh|code)-/, '')
      return channels[name]
        ? json({ access_token: `access-${name}`, refresh_token: `refresh-${name}` })
        : json({ error: 'invalid_grant' }, 400)
    }
    const auth = (init?.headers as Record<string, string>)?.Authorization,
      me = auth ? channels[auth.replace('Bearer access-', '')] : undefined,
      key = url.searchParams.get('key')
    if (!me && key !== 'good-key') return error(401, 'authError')
    if (state.quota <= 0) return error(403, 'quotaExceeded')
    if (state.rateLimited > 0) {
      state.rateLimited--
      return error(403, 'rateLimitExceeded')
    }
    state.quota--
    const path = url.pathname.replace('/youtube/v3', ''),
      body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (path === '/channels') {
      const channel = url.searchParams.get('mine')
        ? me
        : Object.values(channels).find(
            (c) =>
              c.id === url.searchParams.get('id') ||
              `@${c.title}` === url.searchParams.get('forHandle'),
          )
      return json({
        items: channel ? [{ id: channel.id, snippet: { title: channel.title } }] : [],
      })
    }
    if (path === '/playlists' && method === 'GET') {
      const id = url.searchParams.get('id')
      const list = id
        ? [byPlaylist(id)?.playlist].filter(Boolean)
        : url.searchParams.get('mine')
          ? me!.playlists
          : (Object.values(channels)
              .find((c) => c.id === url.searchParams.get('channelId'))
              ?.playlists.filter((p) => p.privacy === 'public') ?? [])
      // Two per page to exercise pagination.
      const offset = Number(url.searchParams.get('pageToken') ?? 0),
        page = list.slice(offset, offset + 2) as FakePlaylist[]
      return json({
        items: page.map((p) => ({
          id: p.id,
          snippet: { title: p.title, description: p.description },
          status: { privacyStatus: p.privacy },
        })),
        ...(offset + 2 < list.length ? { nextPageToken: String(offset + 2) } : {}),
      })
    }
    if (path === '/playlists' && method === 'POST') {
      const playlist = {
        id: `PL${state.nextId++}`,
        title: body.snippet.title,
        description: body.snippet.description,
        privacy: body.status.privacyStatus,
        items: [],
      }
      me!.playlists.push(playlist)
      return json({ id: playlist.id })
    }
    if (path === '/playlists' && method === 'PUT') {
      const found = byPlaylist(body.id)
      if (!found || found.channel !== me) return error(403, 'forbidden')
      found.playlist.title = body.snippet.title
      found.playlist.description = body.snippet.description
      return json({ id: body.id })
    }
    if (path === '/playlists' && method === 'DELETE') {
      const found = byPlaylist(url.searchParams.get('id')!)
      if (!found) return error(404, 'playlistNotFound')
      if (found.channel !== me) return error(403, 'forbidden')
      found.channel.playlists = found.channel.playlists.filter(
        (p) => p !== found.playlist,
      )
      return json(undefined, 204)
    }
    if (path === '/playlistItems' && method === 'GET') {
      const found = byPlaylist(url.searchParams.get('playlistId')!)
      if (!found) return error(404, 'playlistNotFound')
      const offset = Number(url.searchParams.get('pageToken') ?? 0),
        items = found.playlist.items
      return json({
        items: items
          .slice(offset, offset + 2)
          .map((videoId) => ({ contentDetails: { videoId } })),
        ...(offset + 2 < items.length ? { nextPageToken: String(offset + 2) } : {}),
      })
    }
    if (path === '/playlistItems' && method === 'POST') {
      const found = byPlaylist(body.snippet.playlistId)
      if (!found || found.channel !== me) return error(403, 'forbidden')
      if (body.snippet.resourceId.videoId.startsWith('gone'))
        return error(404, 'videoNotFound')
      found.playlist.items.push(body.snippet.resourceId.videoId)
      return json({ id: `item-${state.nextId++}` })
    }
    return error(400, 'unsupported')
  }) as typeof fetch
  return { fetcher, state, channels }
}
export const channelId = (name: string) => `UC${name.padEnd(22, '0')}`

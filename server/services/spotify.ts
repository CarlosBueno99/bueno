import { eq } from 'drizzle-orm'
import type { Database } from '../db/client'
import type { Config } from '../config'
import type { NowPlaying, Artist, Track } from '../../shared/contracts'
import { spotifyData } from '../db/schema'
import { readCredential, saveSpotifyToken } from './settings'
import { providerFetch, UpstreamError } from './http'
// Access tokens last an hour; reuse them instead of exchanging on every read.
// Keyed by the refresh token too, so reconnecting an account invalidates it.
const accessTokens = new Map<
  string,
  { refresh: string; token: string; until: number }
>()
export async function spotifyAccessToken(
  db: Database,
  config: Config,
  userId: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const refresh = await readCredential(
    db,
    config,
    userId,
    'spotifyRefreshToken',
  )
  if (!refresh || !config.spotifyClientId || !config.spotifyClientSecret)
    throw new Error('Spotify connection is not configured')
  const cached = accessTokens.get(userId)
  if (cached && cached.refresh === refresh && cached.until > Date.now())
    return cached.token
  const response = await providerFetch(
    'https://accounts.spotify.com/api/token',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${config.spotifyClientId}:${config.spotifyClientSecret}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refresh,
      }),
    },
    fetcher,
  )
  if (!response.ok) throw new UpstreamError('Spotify token', response.status)
  const data = await response.json()
  if (typeof data.access_token !== 'string')
    throw new Error('Spotify token response invalid')
  const current =
    typeof data.refresh_token === 'string' ? data.refresh_token : refresh
  // Only persist real rotations; rewriting the same token wakes settings feeds.
  if (current !== refresh)
    await saveSpotifyToken(db, config, userId, current)
  const lifetime = Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600
  accessTokens.set(userId, {
    refresh: current,
    token: data.access_token,
    until: Date.now() + (lifetime - 60) * 1000,
  })
  if (accessTokens.size > 1000)
    accessTokens.delete(accessTokens.keys().next().value!)
  return data.access_token
}
export async function refreshSpotify(
  db: Database,
  config: Config,
  userId: string,
  fetcher: typeof fetch = fetch,
) {
  const token = await spotifyAccessToken(db, config, userId, fetcher),
    headers = { Authorization: `Bearer ${token}` }
  const response = await providerFetch(
    'https://api.spotify.com/v1/me/top/artists?limit=10',
    { headers },
    fetcher,
  )
  if (!response.ok) throw new UpstreamError('Spotify artists', response.status)
  const data = await response.json()
  if (!Array.isArray(data.items))
    throw new Error('Spotify artists response invalid')
  const topArtists: Artist[] = data.items.map((a: any) => ({
    id: a.id,
    name: a.name,
    genres: a.genres ?? [],
    popularity: a.popularity ?? 0,
    imageUrl: a.images?.[0]?.url ?? '',
  }))
  const genres: Record<string, number> = {}
  for (const a of topArtists)
    for (const g of a.genres) genres[g] = (genres[g] ?? 0) + 1
  const topGenres = Object.entries(genres)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
  let tracks: Track[] | undefined
  const recent = await providerFetch(
    'https://api.spotify.com/v1/me/player/recently-played?limit=10',
    { headers },
    fetcher,
  )
  if (recent.ok) {
    const body = await recent.json()
    if (Array.isArray(body.items))
      tracks = body.items.map((i: any) => ({
        name: i.track.name,
        artists: i.track.artists.map((a: any) => a.name),
        album: i.track.album.name,
        imageUrl: i.track.album.images?.[0]?.url ?? '',
        playedAt: i.played_at,
      }))
  }
  const payload = {
    topArtists,
    topGenres,
    lastUpdated: new Date(),
    ...(tracks ? { recentlyPlayedTracks: tracks } : {}),
  }
  await db
    .insert(spotifyData)
    .values({ userId, ...payload })
    .onConflictDoUpdate({ target: spotifyData.userId, set: payload })
  return { refreshed: 1 }
}
export function createNowPlayingReader(
  db: Database,
  config: Config,
  fetcher: typeof fetch = fetch,
) {
  const cache = new Map<
    string,
    { until: number; result: Promise<NowPlaying | null> }
  >()
  return (userId: string) => {
    const cached = cache.get(userId)
    if (cached && cached.until > Date.now()) return cached.result
    const result = (async () => {
      const token = await spotifyAccessToken(db, config, userId, fetcher)
      const response = await providerFetch(
        'https://api.spotify.com/v1/me/player/currently-playing',
        { headers: { Authorization: `Bearer ${token}` } },
        fetcher,
      )
      if (response.status === 204) return null
      if (!response.ok)
        throw new UpstreamError('Spotify now-playing', response.status)
      const data = await response.json()
      if (!data.item) return null
      return {
        id: data.item.id,
        name: data.item.name,
        artists: data.item.artists.map((a: any) => a.name),
        album: data.item.album.name,
        imageUrl: data.item.album.images?.[0]?.url ?? '',
        isPlaying: data.is_playing,
        progressMs: data.progress_ms ?? 0,
        durationMs: data.item.duration_ms,
      } satisfies NowPlaying
    })()
    // A failed read is briefly cached too, bounding anonymous upstream pressure.
    cache.set(userId, { until: Date.now() + 10000, result })
    if (cache.size > 1000) cache.delete(cache.keys().next().value!)
    return result
  }
}

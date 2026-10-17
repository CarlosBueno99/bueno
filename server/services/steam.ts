import { eq } from 'drizzle-orm'
import type { Database } from '../db/client'
import type { Config } from '../config'
import { steamData } from '../db/schema'
import { readCredential, readSettings } from './settings'
import { providerFetch, UpstreamError } from './http'
export async function resolveSteamId(
  value: string,
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (/^7656119\d{10}$/.test(value)) return value
  let vanity = value
  if (value.includes('://')) {
    const url = new URL(value)
    if (
      url.hostname !== 'steamcommunity.com' ||
      !/^\/id\/[\w-]+\/?$/.test(url.pathname)
    )
      throw new Error('Invalid Steam vanity URL')
    vanity = url.pathname.split('/')[2]
  }
  if (!/^[\w-]{1,100}$/.test(vanity))
    throw new Error('Invalid Steam ID or vanity name')
  const url = new URL(
    'https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/',
  )
  url.searchParams.set('key', key)
  url.searchParams.set('vanityurl', vanity)
  const response = await providerFetch(url, undefined, fetcher)
  if (!response.ok) throw new UpstreamError('Steam identity', response.status)
  const data = await response.json()
  if (!/^7656119\d{10}$/.test(data.response?.steamid))
    throw new Error('Steam vanity name not found')
  return data.response.steamid
}
export async function refreshSteam(
  db: Database,
  config: Config,
  userId: string,
  fetcher: typeof fetch = fetch,
) {
  const settings = await readSettings(db, userId),
    key = await readCredential(db, config, userId, 'steamApiKey')
  if (!key || !settings.steamId)
    throw new Error('Steam connection is not configured')
  const steamId = await resolveSteamId(settings.steamId, key, fetcher)
  const url = new URL(
    'https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v0001/',
  )
  url.searchParams.set('key', key)
  url.searchParams.set('steamid', steamId)
  const response = await providerFetch(url, undefined, fetcher)
  if (!response.ok)
    throw new UpstreamError('Steam recent games', response.status)
  const body = await response.json(),
    games = body.response?.games ?? []
  const recentGames = games.map((g: any) => ({
    appId: String(g.appid),
    name: g.name,
    playtime2Weeks: g.playtime_2weeks ?? 0,
    playtimeForever: g.playtime_forever ?? 0,
    imgIconUrl: g.img_icon_url
      ? `https://media.steampowered.com/steamcommunity/public/images/apps/${g.appid}/${g.img_icon_url}.jpg`
      : '',
    imgLogoUrl: g.img_logo_url
      ? `https://media.steampowered.com/steamcommunity/public/images/apps/${g.appid}/${g.img_logo_url}.jpg`
      : '',
    headerImageUrl: `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg`,
  }))
  let counters:
    | { kills: number; deaths: number; timePlayed: number; wins: number }
    | undefined
  if (games.some((g: any) => g.appid === 730)) {
    const statsUrl = new URL(
      'https://api.steampowered.com/ISteamUserStats/GetUserStatsForGame/v0002/',
    )
    statsUrl.searchParams.set('appid', '730')
    statsUrl.searchParams.set('key', key)
    statsUrl.searchParams.set('steamid', steamId)
    const result = await providerFetch(statsUrl, undefined, fetcher)
    if (result.ok) {
      const data = await result.json(),
        stats = data.playerstats?.stats
      if (Array.isArray(stats)) {
        const val = (name: string) =>
          stats.find((s: any) => s.name === name)?.value ?? 0
        counters = {
          kills: val('total_kills'),
          deaths: val('total_deaths'),
          timePlayed: val('total_time_played'),
          wins: val('total_wins'),
        }
      }
    }
  }
  const payload = { recentGames, lastUpdated: new Date(), ...counters }
  await db
    .insert(steamData)
    .values({ userId, ...payload })
    .onConflictDoUpdate({ target: steamData.userId, set: payload })
  return { refreshed: 1 }
}

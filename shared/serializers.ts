import type { SteamData, SpotifyData } from './contracts'
import type { steamData, spotifyData, matches } from '../server/db/schema'
export function dto<T extends Record<string, unknown>>(
  row: T,
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row))
    if (value !== null)
      result[key === 'id' ? '_id' : key] =
        value instanceof Date
          ? key === 'insertedDate' || key === 'matchTime'
            ? value.toISOString()
            : value.getTime()
          : value
  return result
}
export function steamDto(
  row: typeof steamData.$inferSelect | undefined,
): SteamData | null {
  return row
    ? {
        recentGames: row.recentGames,
        lastUpdated: row.lastUpdated.getTime(),
        ...(row.kills !== null &&
        row.deaths !== null &&
        row.timePlayed !== null &&
        row.wins !== null
          ? {
              csStats: {
                kills: row.kills,
                deaths: row.deaths,
                timePlayed: row.timePlayed,
                wins: row.wins,
              },
            }
          : {}),
      }
    : null
}
export function spotifyDto(
  row: typeof spotifyData.$inferSelect | undefined,
): SpotifyData | null {
  return row
    ? {
        topArtists: row.topArtists,
        topGenres: row.topGenres,
        recentlyPlayedTracks: row.recentlyPlayedTracks ?? [],
        lastUpdated: row.lastUpdated.getTime(),
      }
    : null
}
export function matchDto(row: typeof matches.$inferSelect) {
  const result = dto(row)
  const statFields = [
    'kills',
    'deaths',
    'assists',
    'headshots',
    'mvps',
    'score',
  ] as const
  if (statFields.every((key) => row[key] !== null))
    result.playerStats = Object.fromEntries(statFields.map((k) => [k, row[k]]))
  for (const k of statFields) delete result[k]
  return result
}

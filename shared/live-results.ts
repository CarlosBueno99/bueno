import { dto, steamDto, spotifyDto, matchDto } from './serializers'

type Row = Record<string, any>
function dates(row: Row) {
  const result = { ...row }
  for (const [key, value] of Object.entries(result))
    if (value != null && !(value instanceof Date) && ['createdAt', 'updatedAt', 'lastUpdated', 'insertedDate', 'fetchedAt', 'matchTime', 'demoUrlLastAttemptAt', 'archiveLastAttemptAt', 'availableAt', 'startedAt', 'finishedAt'].includes(key))
      result[key] = new Date(value)
  return result
}
function provider(row: Row, prefix: string) {
  const values = Object.fromEntries(Object.entries(row).filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]))
  return values.userId == null ? undefined : dates(values)
}
export function liveResult(resource: string, rows: readonly Row[]): unknown {
  if (resource === 'me') return rows[0] ? dto(rows[0]) : null
  if (resource === 'settings') {
    if (!rows[0]) return null
    const { lastDataUpdate, ...row } = rows[0]
    return { ...dto(row), hasSteamApiKey: row.hasSteamApiKey ?? false, hasShareCodeAuthToken: row.hasShareCodeAuthToken ?? false, isConnected: row.isConnected ?? false, lastDataUpdate: lastDataUpdate == null ? null : new Date(lastDataUpdate).getTime() }
  }
  if (resource === 'dashboard') {
    const row = rows[0] ?? {}
    return { ownerId: row.ownerId ?? null, steam: steamDto(provider(row, 'steam_') as any), spotify: spotifyDto(provider(row, 'spotify_') as any), ownerSteam: steamDto(provider(row, 'ownerSteam_') as any), ownerSpotify: spotifyDto(provider(row, 'ownerSpotify_') as any) }
  }
  const ordered = [...rows]
  const order = ({ notes: 'createdAt', 'locations-self': 'insertedDate', 'locations-owner': 'insertedDate', matches: 'fetchedAt', jobs: 'createdAt' } as Record<string, string>)[resource]
  // Materialized delta maps need explicit ordering after inserts/updates.
  if (order) ordered.sort((a, b) => new Date(b[order]).getTime() - new Date(a[order]).getTime() || String(b.id).localeCompare(String(a.id)))
  if (resource === 'admin-users') ordered.sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)))
  return ordered.map(row => resource === 'matches' ? matchDto(dates(row) as any) : dto(dates(row)))
}

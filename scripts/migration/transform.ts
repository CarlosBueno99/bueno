import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  accessSchema,
  roleSchema,
  shareCodePattern,
} from '../../shared/contracts'
export const sourceTables = [
  'users',
  'permissions',
  'tasks',
  'steamData',
  'spotifyData',
  'privateNotes',
  'locations',
  'websiteSettings',
  'cs2Demos',
  'cs2Matches',
] as const
export type SourceTable = (typeof sourceTables)[number]
export type SourceRow = Record<string, any>
export type Snapshot = Record<SourceTable, SourceRow[]>
export type IdentityMap = Record<
  string,
  { clerkUserId: string; role: z.infer<typeof roleSchema> }
>
export function canonical(value: any): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`
  return JSON.stringify(value)
}
export const canonicalHash = (value: any) =>
  createHash('sha256').update(canonical(value)).digest('hex')
export function deterministicId(table: string, id: string) {
  const bytes = createHash('sha256')
    .update(`bueno-migration/v1/${table}/${id}`)
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const h = bytes.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
const text = z.string(),
  num = z.number().finite(),
  epoch = num.refine(
    (v) => Number.isFinite(new Date(v).getTime()),
    'Invalid timestamp',
  ),
  date = z.iso.datetime({ offset: true })
// Convex exports NaN/infinities/negative zero as a tagged little-endian float.
// Keep that JSON in the encrypted source archive; SQL altitude uses NULL for an
// unavailable measurement. Locations with non-finite coordinates stay archived
// instead of inventing a point or exposing an invalid point to the map.
const exportedSpecialFloat = z.object({
  $float: z.string().refine((value) => {
    const bytes = Buffer.from(value, 'base64')
    if (bytes.length !== 8 || bytes.toString('base64') !== value) return false
    const number = bytes.readDoubleLE()
    return !Number.isFinite(number) || Object.is(number, -0)
  }, 'Invalid exported special float'),
}).strict()
const base = { _id: text.min(1), _creationTime: epoch },
  owner = { userId: text.min(1) }
const game = z
  .object({
    appId: text,
    name: text,
    playtime2Weeks: num,
    playtimeForever: num,
    imgIconUrl: text,
    imgLogoUrl: text,
    headerImageUrl: text,
  })
  .strict()
const stats = z
  .object({
    kills: num.int(),
    deaths: num.int(),
    timePlayed: num.int(),
    wins: num.int(),
  })
  .strict()
const artist = z
  .object({
    id: text,
    name: text,
    genres: z.array(text),
    popularity: num,
    imageUrl: text,
  })
  .strict()
const track = z
  .object({
    name: text,
    artists: z.array(text),
    album: text,
    imageUrl: text,
    playedAt: date,
  })
  .strict()
const player = z
  .object({
    kills: num.int(),
    deaths: num.int(),
    assists: num.int(),
    headshots: num.int(),
    mvps: num.int(),
    score: num.int(),
  })
  .strict()
const sourceSchemas: Record<SourceTable, z.ZodType> = {
  users: z
    .object({
      ...base,
      name: text,
      email: text,
      tokenIdentifier: text,
      image: text.optional(),
      onboardingComplete: z.boolean().optional(),
    })
    .strict(),
  permissions: z.object({ ...base, ...owner, role: roleSchema }).strict(),
  tasks: z
    .object({
      ...base,
      text,
      isCompleted: z.boolean(),
      createdAt: epoch.optional(),
      userId: text.optional(),
    })
    .strict(),
  steamData: z
    .object({
      ...base,
      ...owner,
      recentGames: z.array(game),
      csStats: stats.optional(),
      lastUpdated: epoch,
    })
    .strict(),
  spotifyData: z
    .object({
      ...base,
      ...owner,
      topArtists: z.array(artist),
      topGenres: z.array(z.object({ name: text, count: num }).strict()),
      recentlyPlayedTracks: z.array(track).optional(),
      lastUpdated: epoch,
    })
    .strict(),
  privateNotes: z
    .object({
      ...base,
      ...owner,
      title: text,
      content: text,
      createdAt: epoch,
      updatedAt: epoch,
      accessLevel: accessSchema,
    })
    .strict(),
  locations: z
    .object({
      ...base,
      ...owner,
      url: text,
      insertedDate: date,
      latitude: z.union([num.min(-90).max(90), exportedSpecialFloat]),
      longitude: z.union([num.min(-180).max(180), exportedSpecialFloat]),
      displayName: text,
      altitude: z.union([num, exportedSpecialFloat]).optional(),
      street: text.optional(),
      city: text.optional(),
      state: text.optional(),
      zip: text.optional(),
      region: text.optional(),
      phoneNumber: text.optional(),
      label: text.optional(),
      full: text.optional(),
    })
    .strict(),
  websiteSettings: z
    .object({
      ...base,
      ...owner,
      steamApiKey: text.optional(),
      steamId: text.optional(),
      spotifyRefreshToken: text.optional(),
      locationApiPassword: text.optional(),
      cs2SteamUsername: text.optional(),
      cs2LastShareCode: text.optional(),
      cs2ShareCodeAuthToken: text.optional(),
    })
    .strict(),
  cs2Demos: z
    .object({
      ...base,
      fileId: text,
      parsedJson: z.unknown(),
      createdAt: epoch,
      updatedAt: epoch.optional(),
    })
    .strict(),
  cs2Matches: z
    .object({
      ...base,
      ...owner,
      steamId: text.regex(/^7656119\d{10}$/),
      shareCode: text.regex(shareCodePattern),
      fetchedAt: epoch,
      demoUrl: text.optional(),
      demoUrlStatus: z.enum(['pending', 'available', 'missing']).optional(),
      demoUrlLastAttemptAt: epoch.optional(),
      demoUrlError: text.optional(),
      archiveStatus: z.enum(['pending', 'archived', 'failed']).optional(),
      archiveLastAttemptAt: epoch.optional(),
      archiveError: text.optional(),
      matchId: text.optional(),
      matchTime: date.optional(),
      s3ObjectKey: text.optional(),
      teamScores: z.array(num.int()).optional(),
      matchResult: num.int().optional(),
      targetPlayerTeam: num.int().optional(),
      playerStats: player.optional(),
    })
    .strict(),
}
export interface Transformed {
  sourceTable: SourceTable
  sourceId: string
  source: SourceRow
  targetId: string | null
  disposition: 'live' | 'merged' | 'archive'
  targetTable?: string
  value?: Record<string, any>
  secrets?: Record<string, string | undefined>
}
export interface TransformOptions {
  // Explicit import policy: keep deleted-user records encrypted and inaccessible
  // instead of guessing a replacement owner. Default behavior remains strict.
  quarantineOrphans?: boolean
}
export function validateSnapshot(input: unknown): Snapshot {
  const parsed = z
    .object(
      Object.fromEntries(
        sourceTables.map((table) => [table, z.array(sourceSchemas[table])]),
      ),
    )
    .strict()
    .parse(input) as Snapshot
  for (const table of sourceTables) {
    const seen = new Set<string>()
    for (const row of parsed[table]) {
      if (seen.has(row._id)) throw new Error(`Duplicate source ID in ${table}`)
      seen.add(row._id)
    }
  }
  return parsed
}
export function transformSnapshot(
  input: unknown,
  identities: IdentityMap,
  ownerSubject: string,
  options: TransformOptions = {},
): Transformed[] {
  const snapshot = validateSnapshot(input),
    ids = new Map<string, string>(),
    subjects = new Set<string>(),
    permissionMap = new Map<string, SourceRow>()
  for (const p of snapshot.permissions) {
    if (permissionMap.has(p.userId))
      throw new Error('Duplicate source permission')
    permissionMap.set(p.userId, p)
  }
  for (const user of snapshot.users) {
    const mapped = identities[user._id]
    if (!mapped || !/^user_[\w]+$/.test(mapped.clerkUserId))
      throw new Error('Unresolved Clerk subject')
    roleSchema.parse(mapped.role)
    if (subjects.has(mapped.clerkUserId))
      throw new Error('Duplicate Clerk subject mapping')
    subjects.add(mapped.clerkUserId)
    if (mapped.role !== (permissionMap.get(user._id)?.role ?? 'viewer'))
      throw new Error('Reviewed role does not match source permission')
    ids.set(user._id, deterministicId('users', user._id))
  }
  if (
    !snapshot.users.some(
      (u) =>
        identities[u._id].clerkUserId === ownerSubject &&
        identities[u._id].role === 'owner',
    )
  )
    throw new Error('Explicit designated owner mapping required')
  const userId = (id: string) => {
    const mapped = ids.get(id)
    if (!mapped) throw new Error('Orphan user relationship')
    return mapped
  }
  const results: Transformed[] = [],
    seenSingleton = new Set<string>(),
    seenShares = new Set<string>()
  for (const sourceTable of sourceTables)
    for (const source of snapshot[sourceTable]) {
      const row: Transformed = {
        sourceTable,
        sourceId: source._id,
        source,
        targetId: deterministicId(sourceTable, source._id),
        disposition: 'live',
      }
      if (options.quarantineOrphans && source.userId && !ids.has(source.userId)) {
        row.targetId = null
        row.disposition = 'archive'
        results.push(row)
        continue
      }
      if (
        ['steamData', 'spotifyData', 'websiteSettings'].includes(sourceTable)
      ) {
        const key = `${sourceTable}:${source.userId}`
        if (seenSingleton.has(key)) throw new Error('Duplicate singleton rows')
        seenSingleton.add(key)
      }
      switch (sourceTable) {
        case 'users':
          row.targetTable = 'users'
          row.targetId = ids.get(source._id)!
          row.value = {
            id: row.targetId,
            clerkUserId: identities[source._id].clerkUserId,
            role: identities[source._id].role,
            name: source.name,
            email: source.email,
            image: source.image ?? null,
            onboardingComplete: source.onboardingComplete ?? null,
            createdAt: new Date(source._creationTime),
          }
          break
        case 'permissions':
          row.targetId = userId(source.userId)
          row.disposition = 'merged'
          row.value = { userId: row.targetId, role: source.role }
          break
        case 'tasks':
        case 'cs2Demos':
          if (source.userId) userId(source.userId)
          row.targetId = null
          row.disposition = 'archive'
          break
        case 'websiteSettings':
          row.targetTable = 'settings'
          row.targetId = userId(source.userId)
          row.value = {
            userId: row.targetId,
            steamId: source.steamId ?? null,
            steamUsername: source.cs2SteamUsername ?? null,
            lastShareCode: source.cs2LastShareCode ?? null,
            hasSteamApiKey: !!source.steamApiKey,
            hasShareCodeAuthToken: !!source.cs2ShareCodeAuthToken,
            isConnected: !!source.spotifyRefreshToken,
            updatedAt: new Date(source._creationTime),
          }
          row.secrets = {
            steamApiKey: source.steamApiKey,
            spotifyRefreshToken: source.spotifyRefreshToken,
            shareCodeAuthToken: source.cs2ShareCodeAuthToken,
            legacyLocationPassword: source.locationApiPassword,
          }
          break
        case 'steamData':
          row.targetTable = 'steam'
          row.targetId = userId(source.userId)
          row.value = {
            userId: row.targetId,
            recentGames: source.recentGames,
            kills: source.csStats?.kills ?? null,
            deaths: source.csStats?.deaths ?? null,
            timePlayed: source.csStats?.timePlayed ?? null,
            wins: source.csStats?.wins ?? null,
            lastUpdated: new Date(source.lastUpdated),
          }
          break
        case 'spotifyData':
          row.targetTable = 'spotify'
          row.targetId = userId(source.userId)
          row.value = {
            userId: row.targetId,
            topArtists: source.topArtists,
            topGenres: source.topGenres,
            recentlyPlayedTracks: source.recentlyPlayedTracks ?? null,
            lastUpdated: new Date(source.lastUpdated),
          }
          break
        case 'privateNotes':
          row.targetTable = 'notes'
          row.value = {
            id: row.targetId,
            userId: userId(source.userId),
            title: source.title,
            content: source.content,
            accessLevel: source.accessLevel,
            createdAt: new Date(source.createdAt),
            updatedAt: new Date(source.updatedAt),
          }
          break
        case 'locations': {
          const targetUser = userId(source.userId)
          const decode = (value: any): number => typeof value === 'number'
            ? value : Buffer.from(value.$float, 'base64').readDoubleLE()
          const latitude = decode(source.latitude), longitude = decode(source.longitude)
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
            row.targetId = null
            row.disposition = 'archive'
            break
          }
          row.targetTable = 'locations'
          const { _id, _creationTime, ...fields } = source
          row.value = {
            id: row.targetId,
            ...fields,
            userId: targetUser,
            latitude,
            longitude,
            insertedDate: new Date(source.insertedDate),
          }
          if (source.altitude && typeof source.altitude === 'object') {
            const altitude = Buffer.from(source.altitude.$float, 'base64').readDoubleLE()
            row.value.altitude = Number.isFinite(altitude) ? altitude : null
          }
          for (const key of [
            'altitude',
            'street',
            'city',
            'state',
            'zip',
            'region',
            'phoneNumber',
            'label',
            'full',
          ])
            row.value[key] ??= null
          break
        }
        case 'cs2Matches': {
          if (seenShares.has(source.shareCode))
            throw new Error('Duplicate source share code')
          seenShares.add(source.shareCode)
          row.targetTable = 'matches'
          const { _id, _creationTime, playerStats, ...fields } = source
          row.value = {
            id: row.targetId,
            ...fields,
            userId: userId(source.userId),
            fetchedAt: new Date(source.fetchedAt),
            matchTime: source.matchTime ? new Date(source.matchTime) : null,
            demoUrlLastAttemptAt:
              source.demoUrlLastAttemptAt === undefined
                ? null
                : new Date(source.demoUrlLastAttemptAt),
            archiveLastAttemptAt:
              source.archiveLastAttemptAt === undefined
                ? null
                : new Date(source.archiveLastAttemptAt),
          }
          for (const key of [
            'demoUrl',
            'demoUrlStatus',
            'demoUrlError',
            'archiveStatus',
            'archiveError',
            'matchId',
            's3ObjectKey',
            'teamScores',
            'matchResult',
            'targetPlayerTeam',
          ])
            row.value[key] ??= null
          for (const key of [
            'kills',
            'deaths',
            'assists',
            'headshots',
            'mvps',
            'score',
          ])
            row.value[key] = playerStats?.[key] ?? null
          break
        }
      }
      results.push(row)
    }
  return results
}

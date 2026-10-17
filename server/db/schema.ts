import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  jsonb,
  integer,
  doublePrecision,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type {
  Role,
  Access,
  Game,
  Artist,
  Track,
  JobKind,
  YoutubeAccountKind,
  YoutubeSyncMode,
  YoutubeExistingPolicy,
  YoutubeSyncState,
  YoutubeSyncStep,
} from '../../shared/contracts'
const id = () => uuid('id').primaryKey().defaultRandom()
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date' })
export const users = pgTable(
  'users',
  {
    id: id(),
    clerkUserId: text('clerk_user_id').notNull().unique(),
    name: text('name').notNull().default(''),
    email: text('email').notNull().default(''),
    image: text('image'),
    onboardingComplete: boolean('onboarding_complete'),
    role: text('role').$type<Role>().notNull().default('viewer'),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'users_role',
      sql`${t.role} in ('viewer','editor','admin','owner','relatives')`,
    ),
  ],
)
const userId = () =>
  uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' })
export const websiteSettings = pgTable('website_settings', {
  userId: userId().primaryKey(),
  steamId: text('steam_id'),
  steamUsername: text('steam_username'),
  lastShareCode: text('last_share_code'),
  hasSteamApiKey: boolean('has_steam_api_key').notNull().default(false),
  hasShareCodeAuthToken: boolean('has_share_code_auth_token')
    .notNull()
    .default(false),
  isConnected: boolean('is_connected').notNull().default(false),
  updatedAt: time('updated_at').notNull().defaultNow(),
})
export const credentials = pgTable('integration_credentials', {
  userId: userId().primaryKey(),
  steamApiKey: text('steam_api_key'),
  spotifyRefreshToken: text('spotify_refresh_token'),
  shareCodeAuthToken: text('share_code_auth_token'),
  legacyLocationPassword: text('legacy_location_password'),
})
export const steamData = pgTable('steam_data', {
  userId: userId().primaryKey(),
  recentGames: jsonb('recent_games').$type<Game[]>().notNull(),
  kills: integer('kills'),
  deaths: integer('deaths'),
  timePlayed: integer('time_played'),
  wins: integer('wins'),
  lastUpdated: time('last_updated').notNull(),
})
export const spotifyData = pgTable('spotify_data', {
  userId: userId().primaryKey(),
  topArtists: jsonb('top_artists').$type<Artist[]>().notNull(),
  topGenres: jsonb('top_genres')
    .$type<{ name: string; count: number }[]>()
    .notNull(),
  recentlyPlayedTracks: jsonb('recently_played_tracks').$type<Track[]>(),
  lastUpdated: time('last_updated').notNull(),
})
export const notes = pgTable(
  'private_notes',
  {
    id: id(),
    userId: userId(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    accessLevel: text('access_level').$type<Access>().notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
    updatedAt: time('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('notes_owner_time').on(t.userId, t.createdAt, t.id),
    index('notes_access').on(t.accessLevel),
    check(
      'notes_access_valid',
      sql`${t.accessLevel} in ('viewer','editor','admin','owner')`,
    ),
  ],
)
export const locations = pgTable(
  'locations',
  {
    id: id(),
    userId: userId(),
    url: text('url').notNull(),
    insertedDate: time('inserted_date').notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    displayName: text('display_name').notNull(),
    altitude: doublePrecision('altitude'),
    street: text('street'),
    city: text('city'),
    state: text('state'),
    zip: text('zip'),
    region: text('region'),
    phoneNumber: text('phone_number'),
    label: text('label'),
    full: text('full'),
  },
  (t) => [
    index('location_owner_time').on(t.userId, t.insertedDate, t.id),
    check('latitude_range', sql`${t.latitude} between -90 and 90`),
    check('longitude_range', sql`${t.longitude} between -180 and 180`),
  ],
)
export const matches = pgTable(
  'cs2_matches',
  {
    id: id(),
    userId: userId(),
    steamId: text('steam_id').notNull(),
    shareCode: text('share_code').notNull(),
    fetchedAt: time('fetched_at').notNull(),
    demoUrl: text('demo_url'),
    demoUrlStatus: text('demo_url_status').$type<
      'pending' | 'available' | 'missing'
    >(),
    demoUrlLastAttemptAt: time('demo_url_last_attempt_at'),
    demoUrlError: text('demo_url_error'),
    archiveStatus: text('archive_status').$type<
      'pending' | 'archived' | 'failed'
    >(),
    archiveLastAttemptAt: time('archive_last_attempt_at'),
    archiveError: text('archive_error'),
    matchId: text('match_id'),
    matchTime: time('match_time'),
    s3ObjectKey: text('s3_object_key'),
    teamScores: integer('team_scores').array(),
    matchResult: integer('match_result'),
    targetPlayerTeam: integer('target_player_team'),
    kills: integer('kills'),
    deaths: integer('deaths'),
    assists: integer('assists'),
    headshots: integer('headshots'),
    mvps: integer('mvps'),
    score: integer('score'),
  },
  (t) => [
    uniqueIndex('matches_owner_share').on(t.userId, t.shareCode),
    index('matches_owner_time').on(t.userId, t.fetchedAt, t.id),
    index('matches_pending')
      .on(t.userId, t.demoUrlLastAttemptAt)
      .where(sql`${t.s3ObjectKey} is null`),
    check(
      'match_demo_status',
      sql`${t.demoUrlStatus} in ('pending','available','missing')`,
    ),
    check(
      'match_archive_status',
      sql`${t.archiveStatus} in ('pending','archived','failed')`,
    ),
  ],
)
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    userId: userId(),
    kind: text('kind').$type<JobKind>().notNull(),
    state: text('state')
      .$type<'pending' | 'running' | 'succeeded' | 'failed'>()
      .notNull()
      .default('pending'),
    shareCode: text('share_code'),
    slot: text('slot').unique(),
    attempts: integer('attempts').notNull().default(0),
    availableAt: time('available_at').notNull().defaultNow(),
    createdAt: time('created_at').notNull().defaultNow(),
    startedAt: time('started_at'),
    finishedAt: time('finished_at'),
    error: text('error'),
    result: jsonb('result').$type<Record<string, number>>(),
  },
  (t) => [
    uniqueIndex('jobs_active_target')
      .on(t.userId, t.kind)
      .where(sql`${t.state} in ('pending','running')`),
    index('jobs_due').on(t.state, t.availableAt),
    check(
      'job_state_valid',
      sql`${t.state} in ('pending','running','succeeded','failed')`,
    ),
    check(
      'job_kind_valid',
      sql`${t.kind} in ('spotify','steam','cs2','youtube')`,
    ),
  ],
)
export const oauthStates = pgTable(
  'oauth_states',
  {
    hash: text('hash').primaryKey(),
    // A state is only ever accepted by the callback of the provider that issued it.
    provider: text('provider').$type<'spotify' | 'youtube'>().notNull(),
    userId: userId(),
    sessionId: text('session_id').notNull(),
    expiresAt: time('expires_at').notNull(),
    verifier: text('verifier').notNull(),
  },
  (t) => [
    index('oauth_states_expiry').on(t.expiresAt),
    check('oauth_state_provider', sql`${t.provider} in ('spotify','youtube')`),
  ],
)
// Credentials live here encrypted; never add this table to the sync publication.
export const youtubeAccounts = pgTable(
  'youtube_accounts',
  {
    id: id(),
    userId: userId(),
    kind: text('kind').$type<YoutubeAccountKind>().notNull(),
    channelId: text('channel_id').notNull(),
    channelTitle: text('channel_title').notNull(),
    // OAuth refresh token or API key, encrypted with the account id as context.
    credential: text('credential').notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('youtube_accounts_owner_channel').on(
      t.userId,
      t.kind,
      t.channelId,
    ),
    check('youtube_account_kind', sql`${t.kind} in ('oauth','api_key')`),
  ],
)
export const youtubeSyncs = pgTable(
  'youtube_syncs',
  {
    id: id(),
    userId: userId(),
    sourceAccountId: uuid('source_account_id').references(
      () => youtubeAccounts.id,
      { onDelete: 'set null' },
    ),
    targetAccountId: uuid('target_account_id').references(
      () => youtubeAccounts.id,
      { onDelete: 'set null' },
    ),
    mode: text('mode').$type<YoutubeSyncMode>().notNull(),
    existingPolicy: text('existing_policy')
      .$type<YoutubeExistingPolicy>()
      .notNull()
      .default('keep'),
    state: text('state')
      .$type<YoutubeSyncState>()
      .notNull()
      .default('pending'),
    // Planned once when the sync first runs, then advanced step by step.
    steps: jsonb('steps').$type<YoutubeSyncStep[]>(),
    resumeAt: time('resume_at'),
    error: text('error'),
    createdAt: time('created_at').notNull().defaultNow(),
    finishedAt: time('finished_at'),
  },
  (t) => [
    index('youtube_syncs_owner_time').on(t.userId, t.createdAt),
    uniqueIndex('youtube_syncs_one_active')
      .on(t.userId)
      .where(sql`${t.state} in ('pending','running','waiting_quota')`),
    check('youtube_sync_mode', sql`${t.mode} in ('full','one_way')`),
    check(
      'youtube_sync_policy',
      sql`${t.existingPolicy} in ('keep','delete')`,
    ),
    check(
      'youtube_sync_state',
      sql`${t.state} in ('pending','running','waiting_quota','succeeded','failed')`,
    ),
  ],
)
export const migrationRows = pgTable('migration_rows', {
  sourceKey: text('source_key').primaryKey(),
  dataset: text('dataset').notNull(),
  sourceTable: text('source_table').notNull(),
  sourceId: text('source_id').notNull(),
  targetId: text('target_id'),
  sourceHash: text('source_hash').notNull(),
  sourceEncrypted: text('source_encrypted').notNull(),
  transformedHash: text('transformed_hash').notNull(),
  disposition: text('disposition').notNull(),
})

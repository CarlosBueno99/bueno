import { z } from 'zod'
export const shareCodePattern =
  /^CSGO(?:-[ABCDEFGHJKLMNOPQRSTUVWXYZabcdefhijkmnopqrstuvwxyz23456789]{5}){5}$/
export const roleSchema = z.enum([
  'viewer',
  'editor',
  'admin',
  'owner',
  'relatives',
])
export const accessSchema = z.enum(['viewer', 'editor', 'admin', 'owner'])
export type Role = z.infer<typeof roleSchema>
export type Access = z.infer<typeof accessSchema>
export interface User {
  _id: string
  name: string
  email: string
  image?: string
  onboardingComplete?: boolean
  role: Role
}
export interface Game {
  appId: string
  name: string
  playtime2Weeks: number
  playtimeForever: number
  imgIconUrl: string
  imgLogoUrl: string
  headerImageUrl: string
}
export interface SteamData {
  recentGames: Game[]
  lastUpdated: number
  csStats?: { kills: number; deaths: number; timePlayed: number; wins: number }
}
export interface Artist {
  id: string
  name: string
  genres: string[]
  popularity: number
  imageUrl: string
}
export interface Track {
  name: string
  artists: string[]
  album: string
  imageUrl: string
  playedAt: string
}
export interface SpotifyData {
  topArtists: Artist[]
  topGenres: { name: string; count: number }[]
  recentlyPlayedTracks: Track[]
  lastUpdated: number
}
export interface NowPlaying {
  id: string
  name: string
  artists: string[]
  album: string
  imageUrl: string
  isPlaying: boolean
  progressMs: number
  durationMs: number
}
export interface Dashboard {
  ownerId: string | null
  steam: SteamData | null
  spotify: SpotifyData | null
  ownerSteam: SteamData | null
  ownerSpotify: SpotifyData | null
}
export interface Note {
  _id: string
  userId: string
  title: string
  content: string
  createdAt: number
  updatedAt: number
  accessLevel: Access
}
export interface Settings {
  steamId?: string
  steamUsername?: string
  lastShareCode?: string
  hasSteamApiKey: boolean
  hasShareCodeAuthToken: boolean
  isConnected: boolean
  lastDataUpdate: number | null
}
export interface Location {
  _id: string
  userId: string
  url: string
  insertedDate: string
  latitude: number
  longitude: number
  displayName: string
  altitude?: number
  street?: string
  city?: string
  state?: string
  zip?: string
  region?: string
  phoneNumber?: string
  label?: string
  full?: string
}
export interface PlayerStats {
  kills: number
  deaths: number
  assists: number
  headshots: number
  mvps: number
  score: number
}
export interface Match {
  _id: string
  userId: string
  steamId: string
  shareCode: string
  fetchedAt: number
  demoUrl?: string
  demoUrlStatus?: 'pending' | 'available' | 'missing'
  demoUrlError?: string
  archiveStatus?: 'pending' | 'archived' | 'failed'
  archiveError?: string
  s3ObjectKey?: string
  matchId?: string
  matchTime?: string
  teamScores?: number[]
  matchResult?: number
  targetPlayerTeam?: number
  playerStats?: PlayerStats
}
export const jobKindSchema = z.enum(['spotify', 'steam', 'cs2', 'youtube'])
export type JobKind = z.infer<typeof jobKindSchema>
// YouTube jobs are created by playlist syncs, never requested directly.
export const manualJobKindSchema = z.enum(['spotify', 'steam', 'cs2'])
export type ScheduledJobKind = z.infer<typeof manualJobKindSchema>
export interface Job {
  _id: string
  userId: string
  kind: JobKind
  state: 'pending' | 'running' | 'succeeded' | 'failed'
  attempts: number
  error?: string
  createdAt: number
  result?: Record<string, number>
}
const secret = z
  .string()
  .max(4096)
  .refine(
    (v) => !v.includes('*'),
    'Enter a new secret, not a masked placeholder',
  )
export const settingsInput = z
  .object({
    steamId: z.string().max(200).optional(),
    steamApiKey: secret.optional(),
    steamUsername: z.string().max(100).optional(),
    lastShareCode: z.string().regex(shareCodePattern).optional(),
    shareCodeAuthToken: secret.optional(),
  })
  .strict()
export const noteInput = z
  .object({
    title: z.string().min(1).max(500),
    content: z.string().min(1).max(100000),
    accessLevel: accessSchema,
  })
  .strict()
export const jobInput = z
  .object({
    kind: manualJobKindSchema,
    shareCode: z.string().regex(shareCodePattern).optional(),
  })
  .strict()
export type YoutubeAccountKind = 'oauth' | 'api_key'
export interface YoutubeAccount {
  _id: string
  kind: YoutubeAccountKind
  channelId: string
  channelTitle: string
  createdAt: number
}
export const youtubeSyncModeSchema = z.enum(['full', 'one_way'])
export type YoutubeSyncMode = z.infer<typeof youtubeSyncModeSchema>
// What happens to receiving-account playlists in a one-way sync:
// 'keep' leaves them alone (colliding names are renamed), 'delete' removes them.
export const youtubeExistingPolicySchema = z.enum(['keep', 'delete'])
export type YoutubeExistingPolicy = z.infer<typeof youtubeExistingPolicySchema>
export type YoutubeSyncState =
  | 'pending'
  | 'running'
  | 'waiting_quota'
  | 'succeeded'
  | 'failed'
export type YoutubeSide = 'source' | 'target'
export type YoutubeSyncStep =
  | { op: 'delete'; playlistId: string; title: string; done?: boolean }
  | {
      op: 'rename'
      playlistId: string
      from: string
      to: string
      done?: boolean
    }
  | {
      op: 'copy'
      // Account the playlist is read from; the other account receives it.
      from: YoutubeSide
      playlistId: string
      title: string
      description: string
      privacy: string
      // Existing playlist to merge into; set once created for new playlists.
      targetPlaylistId?: string
      // Recorded before the create call so a resumed run can find the result.
      creating?: boolean
      created?: boolean
      added?: number
      done?: boolean
    }
export interface YoutubeSync {
  _id: string
  sourceAccountId?: string
  targetAccountId?: string
  mode: YoutubeSyncMode
  existingPolicy: YoutubeExistingPolicy
  state: YoutubeSyncState
  steps?: YoutubeSyncStep[]
  resumeAt?: number
  error?: string
  createdAt: number
  finishedAt?: number
}
export const youtubeSyncInput = z
  .object({
    sourceAccountId: z.string().uuid(),
    targetAccountId: z.string().uuid(),
    mode: youtubeSyncModeSchema,
    existingPolicy: youtubeExistingPolicySchema.default('keep'),
    // Deleting playlists requires echoing the receiving channel's title.
    confirmDelete: z.string().max(200).optional(),
  })
  .strict()
export const youtubeApiKeyInput = z
  .object({
    apiKey: secret,
    channel: z
      .string()
      .trim()
      .regex(/^(?:UC[\w-]{22}|@[\w.-]{3,100})$/, 'Use a channel ID or @handle'),
  })
  .strict()

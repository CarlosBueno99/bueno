import type { Keyring } from './security/credentials'
export interface Config {
  realtimeProvider?: 'electric' | 'neon'
  neonRealtimeUrl?: string
  neonRealtimeSecret?: string
  neonRealtimeDatabase?: string
  ownerClerkId: string
  origins: string[]
  credentialKeys: Keyring
  credentialKeyVersion: string
  syncSigningSecret: string
  electricUrl: string
  electricSecret: string
  locationApiKey?: string
  locationLegacyOwnerId?: string
  spotifyClientId?: string
  spotifyClientSecret?: string
  spotifyRedirectUri?: string
  googleClientId?: string
  googleClientSecret?: string
  youtubeRedirectUri?: string
  maintenance: boolean
  demoJsonPath?: string
}
export function readConfig(): Config {
  const origins = (process.env.FRONTEND_URL ?? 'http://localhost:5173')
    .split(',')
    .map((v) => new URL(v.trim()).origin)
  if (process.env.NODE_ENV === 'production' && !process.env.FRONTEND_URL)
    throw new Error('FRONTEND_URL is required')
  let credentialKeys: Keyring
  try {
    credentialKeys = JSON.parse(process.env.CREDENTIAL_KEYS ?? '{}')
  } catch {
    throw new Error('Credential keyring configuration invalid')
  }
  return {
    realtimeProvider: process.env.REALTIME_PROVIDER === 'neon' ? 'neon' : 'electric',
    neonRealtimeUrl: process.env.NEON_REALTIME_URL,
    neonRealtimeSecret: process.env.NEON_REALTIME_SECRET,
    neonRealtimeDatabase: process.env.NEON_REALTIME_DATABASE,
    ownerClerkId: process.env.OWNER_CLERK_USER_ID ?? '',
    origins,
    credentialKeys,
    credentialKeyVersion: process.env.CREDENTIAL_KEY_VERSION ?? 'v1',
    syncSigningSecret: process.env.SYNC_SIGNING_SECRET ?? '',
    electricUrl: process.env.ELECTRIC_URL ?? 'http://localhost:5133',
    electricSecret: process.env.ELECTRIC_SECRET ?? '',
    locationApiKey: process.env.LOCATION_API_KEY,
    locationLegacyOwnerId: process.env.LOCATION_LEGACY_OWNER_ID,
    spotifyClientId: process.env.SPOTIFY_CLIENT_ID,
    spotifyClientSecret: process.env.SPOTIFY_CLIENT_SECRET,
    spotifyRedirectUri: process.env.SPOTIFY_REDIRECT_URI,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
    youtubeRedirectUri: process.env.YOUTUBE_REDIRECT_URI,
    maintenance: process.env.MAINTENANCE_MODE === 'true',
    demoJsonPath: process.env.DEMO_JSON_PATH,
  }
}

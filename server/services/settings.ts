import { eq } from 'drizzle-orm'
import { credentials, websiteSettings, spotifyData } from '../db/schema'
import type { Database } from '../db/client'
import type { Config } from '../config'
import { encryptCredential, decryptCredential } from '../security/credentials'
import { settingsInput } from '../../shared/contracts'
export async function readSettings(db: Database, userId: string) {
  const [settings] = await db
    .select()
    .from(websiteSettings)
    .where(eq(websiteSettings.userId, userId))
  const [spotify] = await db
    .select({ lastUpdated: spotifyData.lastUpdated })
    .from(spotifyData)
    .where(eq(spotifyData.userId, userId))
  return {
    steamId: settings?.steamId ?? undefined,
    steamUsername: settings?.steamUsername ?? undefined,
    lastShareCode: settings?.lastShareCode ?? undefined,
    hasSteamApiKey: settings?.hasSteamApiKey ?? false,
    hasShareCodeAuthToken: settings?.hasShareCodeAuthToken ?? false,
    isConnected: settings?.isConnected ?? false,
    lastDataUpdate: spotify?.lastUpdated.getTime() ?? null,
  }
}
export async function saveSettings(
  db: Database,
  config: Config,
  userId: string,
  input: unknown,
) {
  const data = settingsInput.parse(input)
  await db.transaction(async (tx) => {
    const safe: Partial<typeof websiteSettings.$inferInsert> = {
      updatedAt: new Date(),
    }
    const encrypted: Partial<typeof credentials.$inferInsert> = {}
    for (const field of ['steamId', 'steamUsername', 'lastShareCode'] as const)
      if (data[field]) safe[field] = data[field]
    for (const field of ['steamApiKey', 'shareCodeAuthToken'] as const)
      if (data[field]) {
        encrypted[field] = encryptCredential(
          data[field]!,
          userId,
          field,
          config.credentialKeys,
          config.credentialKeyVersion,
        )
        if (field === 'steamApiKey') safe.hasSteamApiKey = true
        else safe.hasShareCodeAuthToken = true
      }
    await tx
      .insert(websiteSettings)
      .values({ userId, ...safe })
      .onConflictDoUpdate({ target: websiteSettings.userId, set: safe })
    if (Object.keys(encrypted).length)
      await tx
        .insert(credentials)
        .values({ userId, ...encrypted })
        .onConflictDoUpdate({ target: credentials.userId, set: encrypted })
  })
}
export async function readCredential(
  db: Database,
  config: Config,
  userId: string,
  field: 'steamApiKey' | 'shareCodeAuthToken' | 'spotifyRefreshToken',
) {
  const [row] = await db
    .select({ value: credentials[field] })
    .from(credentials)
    .where(eq(credentials.userId, userId))
  return row?.value
    ? decryptCredential(row.value, userId, field, config.credentialKeys)
    : null
}
export async function saveSpotifyToken(
  db: Database,
  config: Config,
  userId: string,
  token: string,
) {
  const encrypted = encryptCredential(
    token,
    userId,
    'spotifyRefreshToken',
    config.credentialKeys,
    config.credentialKeyVersion,
  )
  await db.transaction(async (tx) => {
    await tx
      .insert(credentials)
      .values({ userId, spotifyRefreshToken: encrypted })
      .onConflictDoUpdate({
        target: credentials.userId,
        set: { spotifyRefreshToken: encrypted },
      })
    await tx
      .insert(websiteSettings)
      .values({ userId, isConnected: true })
      .onConflictDoUpdate({
        target: websiteSettings.userId,
        set: { isConnected: true, updatedAt: new Date() },
      })
  })
}

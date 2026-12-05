import { and, eq, isNull, asc, desc, sql, or, lt, gt } from 'drizzle-orm'
import type { Database } from '../db/client'
import type { Config } from '../config'
import { matches, websiteSettings } from '../db/schema'
import { readSettings, readCredential } from './settings'
import { resolveSteamId } from './steam'
import { providerFetch, UpstreamError } from './http'
import { enrichMatches, type EnrichedMatch } from './steam-gc'
import { archiveDemo } from './archive'
import { shareCodePattern } from '../../shared/contracts'
export interface Cs2Adapters {
  fetcher?: typeof fetch
  enrich?: (codes: string[], steamId: string) => Promise<EnrichedMatch[]>
  archive?: (steamId: string, shareCode: string, url: string) => Promise<string>
}
export async function discoverCodes(
  steamId: string,
  token: string,
  key: string,
  cursor: string,
  fetcher: typeof fetch = fetch,
) {
  const codes: string[] = []
  let error: string | undefined
  for (let i = 0; i < 30; i++) {
    try {
      const url = new URL(
        'https://api.steampowered.com/ICSGOPlayers_730/GetNextMatchSharingCode/v1',
      )
      for (const [k, v] of Object.entries({
        key,
        steamid: steamId,
        steamidkey: token,
        knowncode: cursor,
      }))
        url.searchParams.set(k, v)
      const response = await providerFetch(url, undefined, fetcher)
      if (response.status === 202) break
      if (response.status === 412) {
        error = 'Steam match discovery needs a recent share code; update CS2 settings'
        break
      }
      if (response.status === 403) {
        error = 'Steam match discovery authentication code was rejected; update CS2 settings'
        break
      }
      if (!response.ok)
        throw new UpstreamError('Steam match discovery', response.status)
      const data = await response.json(),
        next = data.result?.nextcode
      if (!next || next === 'n/a') break
      if (!shareCodePattern.test(next))
        throw new Error('Steam returned an invalid share code')
      if (next === cursor || codes.includes(next)) break
      codes.push(next)
      cursor = next
    } catch (e) {
      error =
        e instanceof UpstreamError ? e.message : 'Steam match discovery failed'
      break
    }
  }
  return { codes, error }
}
export async function runCs2(
  db: Database,
  config: Config,
  userId: string,
  shareCode?: string,
  adapters: Cs2Adapters = {},
) {
  const settings = await readSettings(db, userId),
    key =
      (await readCredential(db, config, userId, 'steamApiKey')) ??
      process.env.STEAM_API_KEY
  if (!settings.steamId || !key)
    throw new Error('Steam settings are required for CS2 processing')
  const steamId = await resolveSteamId(settings.steamId, key, adapters.fetcher)
  let discoveryError: string | undefined,
    codes: string[] = []
  if (shareCode) codes = [shareCode]
  else {
    const token = await readCredential(db, config, userId, 'shareCodeAuthToken')
    let cursor = settings.lastShareCode
    if (!cursor) {
      // Existing accounts can resume from their imported match history.
      // Never borrow a cursor from another owner or a previous Steam account.
      const [latest] = await db
        .select({ shareCode: matches.shareCode })
        .from(matches)
        .where(and(eq(matches.userId, userId), eq(matches.steamId, steamId)))
        .orderBy(
          desc(sql`coalesce(${matches.matchTime}, ${matches.fetchedAt})`),
          desc(matches.fetchedAt),
          desc(matches.id),
        )
        .limit(1)
      cursor = latest?.shareCode
    }
    if (!token || !cursor)
      throw new Error('CS2 token and starting share code are required')
    const found = await discoverCodes(
      steamId,
      token,
      key,
      cursor,
      adapters.fetcher,
    )
    codes = found.codes
    discoveryError = found.error
    // Invalid discovery inputs need an edit, not a coordinator login or upload.
    if (discoveryError && !codes.length) throw new Error(discoveryError)
  }
  await db.transaction(async (tx) => {
    for (const code of codes)
      await tx
        .insert(matches)
        .values({
          userId,
          steamId,
          shareCode: code,
          fetchedAt: new Date(),
          demoUrlStatus: 'pending',
          archiveStatus: 'pending',
        })
        .onConflictDoNothing()
    if (!shareCode && codes.length)
      await tx
        .update(websiteSettings)
        .set({ lastShareCode: codes.at(-1)!, updatedAt: new Date() })
        .where(
          and(
            eq(websiteSettings.userId, userId),
            settings.lastShareCode
              ? eq(websiteSettings.lastShareCode, settings.lastShareCode)
              : isNull(websiteSettings.lastShareCode),
            eq(websiteSettings.steamId, settings.steamId!),
          ),
        )
  })
  const pending = await db
    .select()
    .from(matches)
    .where(
      and(
        eq(matches.userId, userId),
        isNull(matches.s3ObjectKey),
        config.cs2ArchiveEnabled ? undefined : isNull(matches.demoUrl),
        shareCode
          ? eq(matches.shareCode, shareCode)
          : // Demos that came back missing are retried daily for a month, then
            // left alone: Valve expires them, so lookups can never succeed.
            or(
              sql`${matches.demoUrlStatus} is distinct from 'missing'`,
              and(
                lt(matches.demoUrlLastAttemptAt, new Date(Date.now() - 86400000)),
                gt(matches.fetchedAt, new Date(Date.now() - 30 * 86400000)),
              ),
            ),
      ),
    )
    .orderBy(
      sql`${matches.demoUrlLastAttemptAt} asc nulls first`,
      asc(matches.fetchedAt),
    )
    .limit(30)
  let archived = 0,
    missing = 0,
    failed = 0
  const targets = new Map<string, typeof pending>()
  for (const match of pending) {
    const target = targets.get(match.steamId) ?? []
    target.push(match)
    targets.set(match.steamId, target)
  }
  for (const [batchSteamId, targetMatches] of targets) {
    for (let offset = 0; offset < targetMatches.length; offset += 4) {
      const batch = targetMatches.slice(offset, offset + 4),
        needsEnrichment = batch.filter((match) => !match.demoUrl),
        results = needsEnrichment.length
          ? await (adapters.enrich ?? enrichMatches)(
              needsEnrichment.map((m) => m.shareCode),
              batchSteamId,
            )
          : []
      for (const match of batch) {
        const result = results.find((r) => r.shareCode === match.shareCode),
          now = new Date(),
          demoUrl = match.demoUrl ?? result?.demoUrl
        if (!demoUrl) {
          missing++
          await db
            .update(matches)
            .set({
              demoUrlStatus: 'missing',
              demoUrlLastAttemptAt: now,
              demoUrlError: 'Demo URL unavailable',
            })
            .where(eq(matches.id, match.id))
          continue
        }
        const metadata = {
          demoUrl,
          demoUrlStatus: 'available' as const,
          demoUrlLastAttemptAt: now,
          demoUrlError: null,
          matchId: result?.matchId,
          matchTime: result?.matchTime ? new Date(result.matchTime) : undefined,
          teamScores: result?.teamScores,
          matchResult: result?.matchResult,
          targetPlayerTeam: result?.targetPlayerTeam,
          ...result?.playerStats,
        }
        await db.update(matches).set(metadata).where(eq(matches.id, match.id))
        // Keep discovery and enrichment usable without optional S3 storage.
        // Pending archives can be picked up after storage is enabled later.
        if (!config.cs2ArchiveEnabled) continue
        try {
          const key = await (adapters.archive ?? archiveDemo)(
            match.steamId,
            match.shareCode,
            demoUrl,
          )
          await db
            .update(matches)
            .set({
              s3ObjectKey: key,
              archiveStatus: 'archived',
              archiveLastAttemptAt: now,
              archiveError: null,
            })
            .where(eq(matches.id, match.id))
          archived++
        } catch {
          failed++
          await db
            .update(matches)
            .set({
              archiveStatus: 'failed',
              archiveLastAttemptAt: now,
              archiveError:
                'Demo archival failed; verify replay availability and S3 configuration',
            })
            .where(eq(matches.id, match.id))
        }
      }
    }
  }
  if (discoveryError) throw new Error(discoveryError)
  if (failed)
    throw new Error(`${failed} demo archives failed; persisted work will retry`)
  return {
    discovered: codes.length,
    archived,
    missing,
    processed: pending.length,
  }
}

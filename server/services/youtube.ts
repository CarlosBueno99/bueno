import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { Database } from '../db/client'
import type { Config } from '../config'
import type { jobs } from '../db/schema'
import { youtubeAccounts, youtubeSyncs } from '../db/schema'
import { encryptCredential, decryptCredential } from '../security/credentials'
import { providerFetch, UpstreamError } from './http'
import type {
  YoutubeAccountKind,
  YoutubeExistingPolicy,
  YoutubeSyncMode,
  YoutubeSyncStep,
} from '../../shared/contracts'
const API = 'https://www.googleapis.com/youtube/v3'
export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube'
export const ACTIVE_SYNC_STATES = ['pending', 'running', 'waiting_quota'] as const
const TITLE_LIMIT = 150
export class YoutubeQuotaError extends Error {
  // Daily quota waits for the reset; per-second rate limits retry shortly.
  constructor(public daily = true) {
    super(daily ? 'YouTube daily quota exhausted' : 'YouTube rate limited')
  }
}
export interface YoutubeAuth {
  token?: string
  key?: string
}
export interface Playlist {
  id: string
  title: string
  description: string
  privacy: string
}
type Account = typeof youtubeAccounts.$inferSelect
const credentialField = (accountId: string) => `youtube:${accountId}`
async function call(
  auth: YoutubeAuth,
  method: string,
  path: string,
  params: Record<string, string>,
  fetcher: typeof fetch,
  body?: unknown,
): Promise<{ status: number; reason?: string; data?: any }> {
  const url = new URL(API + path)
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value)
  if (auth.key) url.searchParams.set('key', auth.key)
  const response = await providerFetch(
    url,
    {
      method,
      headers: {
        ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    },
    fetcher,
  )
  const data =
    response.status === 204 ? undefined : await response.json().catch(() => undefined)
  const reason: string | undefined = data?.error?.errors?.[0]?.reason
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded')
    throw new YoutubeQuotaError()
  if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded')
    throw new YoutubeQuotaError(false)
  return { status: response.status, reason, data }
}
async function request(
  auth: YoutubeAuth,
  method: string,
  path: string,
  params: Record<string, string>,
  fetcher: typeof fetch,
  body?: unknown,
) {
  const result = await call(auth, method, path, params, fetcher, body)
  if (result.status >= 300)
    throw new UpstreamError(`YouTube ${method} ${path}`, result.status)
  return result.data
}
export async function exchangeGoogleCode(
  config: Config,
  code: string,
  verifier: string,
  fetcher: typeof fetch,
) {
  const response = await providerFetch(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: config.googleClientId!,
        client_secret: config.googleClientSecret!,
        redirect_uri: config.youtubeRedirectUri!,
      }),
    },
    fetcher,
  )
  if (!response.ok) throw new UpstreamError('Google token', response.status)
  const data = await response.json()
  if (
    typeof data.access_token !== 'string' ||
    typeof data.refresh_token !== 'string'
  )
    throw new Error('YouTube token response invalid')
  return { accessToken: data.access_token, refreshToken: data.refresh_token }
}
async function refreshAccessToken(
  config: Config,
  refreshToken: string,
  fetcher: typeof fetch,
) {
  if (!config.googleClientId || !config.googleClientSecret)
    throw new Error('YouTube connection is not configured')
  const response = await providerFetch(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: config.googleClientId,
        client_secret: config.googleClientSecret,
      }),
    },
    fetcher,
  )
  if (response.status === 400 || response.status === 401)
    throw new Error('YouTube connection expired; reconnect the account')
  if (!response.ok) throw new UpstreamError('Google token', response.status)
  const data = await response.json()
  if (typeof data.access_token !== 'string')
    throw new Error('YouTube token response invalid')
  return data.access_token as string
}
export async function fetchChannel(
  auth: YoutubeAuth,
  selector: { mine: true } | { id: string } | { forHandle: string },
  fetcher: typeof fetch,
) {
  const params: Record<string, string> = { part: 'snippet' }
  if ('mine' in selector) params.mine = 'true'
  else if ('id' in selector) params.id = selector.id
  else params.forHandle = selector.forHandle
  const data = await request(auth, 'GET', '/channels', params, fetcher)
  const channel = data?.items?.[0]
  if (!channel) return null
  return { id: channel.id as string, title: channel.snippet?.title as string }
}
export async function saveYoutubeAccount(
  db: Database,
  config: Config,
  userId: string,
  kind: YoutubeAccountKind,
  channel: { id: string; title: string },
  secret: string,
) {
  // Reconnecting a channel replaces its credential; the id is the AAD context.
  const [existing] = await db
    .select({ id: youtubeAccounts.id })
    .from(youtubeAccounts)
    .where(
      and(
        eq(youtubeAccounts.userId, userId),
        eq(youtubeAccounts.kind, kind),
        eq(youtubeAccounts.channelId, channel.id),
      ),
    )
  const id = existing?.id ?? randomUUID(),
    credential = encryptCredential(
      secret,
      userId,
      credentialField(id),
      config.credentialKeys,
      config.credentialKeyVersion,
    )
  const [saved] = await db
    .insert(youtubeAccounts)
    .values({
      id,
      userId,
      kind,
      channelId: channel.id,
      channelTitle: channel.title,
      credential,
    })
    .onConflictDoUpdate({
      target: youtubeAccounts.id,
      set: { channelTitle: channel.title, credential },
    })
    .returning()
  return saved
}
export async function authFor(
  config: Config,
  account: Account,
  fetcher: typeof fetch,
): Promise<YoutubeAuth> {
  const secret = decryptCredential(
    account.credential,
    account.userId,
    credentialField(account.id),
    config.credentialKeys,
  )
  return account.kind === 'api_key'
    ? { key: secret }
    : { token: await refreshAccessToken(config, secret, fetcher) }
}
export async function listPlaylists(
  auth: YoutubeAuth,
  account: Pick<Account, 'kind' | 'channelId'>,
  fetcher: typeof fetch,
): Promise<Playlist[]> {
  const playlists: Playlist[] = []
  let pageToken = ''
  do {
    const data = await request(
      auth,
      'GET',
      '/playlists',
      {
        part: 'snippet,status',
        maxResults: '50',
        ...(account.kind === 'oauth'
          ? { mine: 'true' }
          : { channelId: account.channelId }),
        ...(pageToken ? { pageToken } : {}),
      },
      fetcher,
    )
    for (const item of data?.items ?? [])
      playlists.push({
        id: item.id,
        title: item.snippet?.title ?? '',
        description: item.snippet?.description ?? '',
        privacy: item.status?.privacyStatus ?? 'private',
      })
    pageToken = data?.nextPageToken ?? ''
  } while (pageToken)
  return playlists
}
async function listVideoIds(
  auth: YoutubeAuth,
  playlistId: string,
  fetcher: typeof fetch,
) {
  const ids: string[] = []
  let pageToken = ''
  do {
    const data = await request(
      auth,
      'GET',
      '/playlistItems',
      {
        part: 'contentDetails',
        maxResults: '50',
        playlistId,
        ...(pageToken ? { pageToken } : {}),
      },
      fetcher,
    )
    for (const item of data?.items ?? [])
      if (item.contentDetails?.videoId) ids.push(item.contentDetails.videoId)
    pageToken = data?.nextPageToken ?? ''
  } while (pageToken)
  return ids
}
const titleKey = (title: string) => title.trim().toLowerCase()
function uniqueTitle(base: string, suffix: string, taken: Set<string>) {
  for (let n = 1; ; n++) {
    const tail = n === 1 ? suffix : `${suffix} ${n}`,
      title = `${base.trim().slice(0, TITLE_LIMIT - tail.length)}${tail}`
    if (!taken.has(titleKey(title))) {
      taken.add(titleKey(title))
      return title
    }
  }
}
// Pure planning: given both accounts' playlists, decide every change up front
// so a resumed run never re-plans against playlists it has already created.
export function planSync(
  mode: YoutubeSyncMode,
  policy: YoutubeExistingPolicy,
  source: Playlist[],
  target: Playlist[],
  today: string,
): YoutubeSyncStep[] {
  const copy = (
    from: 'source' | 'target',
    p: Playlist,
    targetPlaylistId?: string,
  ): YoutubeSyncStep => ({
    op: 'copy',
    from,
    playlistId: p.id,
    title: p.title,
    description: p.description,
    privacy: p.privacy,
    ...(targetPlaylistId ? { targetPlaylistId } : {}),
  })
  if (mode === 'one_way') {
    const steps: YoutubeSyncStep[] = []
    if (policy === 'delete')
      for (const p of target)
        steps.push({ op: 'delete', playlistId: p.id, title: p.title })
    else {
      const incoming = new Set(source.map((p) => titleKey(p.title))),
        taken = new Set([...incoming, ...target.map((p) => titleKey(p.title))])
      for (const p of target)
        if (incoming.has(titleKey(p.title)))
          steps.push({
            op: 'rename',
            playlistId: p.id,
            from: p.title,
            to: uniqueTitle(p.title, ` (before sync ${today})`, taken),
          })
    }
    return [...steps, ...source.map((p) => copy('source', p))]
  }
  // Full: union both ways. Same-titled playlists merge instead of duplicating.
  const unmatched = new Map<string, Playlist[]>()
  for (const p of target)
    unmatched.set(titleKey(p.title), [
      ...(unmatched.get(titleKey(p.title)) ?? []),
      p,
    ])
  const pairs = new Map<string, string>(),
    steps: YoutubeSyncStep[] = []
  for (const p of source) {
    const match = unmatched.get(titleKey(p.title))?.shift()
    if (match) pairs.set(match.id, p.id)
    steps.push(copy('source', p, match?.id))
  }
  for (const p of target) steps.push(copy('target', p, pairs.get(p.id)))
  return steps
}
// Daily YouTube quota resets at midnight Pacific; 08:05 UTC is after it year-round.
export function nextQuotaReset(now: number) {
  const reset = new Date(now)
  reset.setUTCHours(8, 5, 0, 0)
  if (reset.getTime() <= now) reset.setUTCDate(reset.getUTCDate() + 1)
  return reset
}
export interface RunOptions {
  fetcher?: typeof fetch
  now?: () => number
  budgetMs?: number
}
export async function runYoutubeSync(
  db: Database,
  config: Config,
  job: typeof jobs.$inferSelect,
  options: RunOptions = {},
): Promise<Record<string, number>> {
  const fetcher = options.fetcher ?? fetch,
    now = options.now ?? Date.now,
    started = now(),
    budget = options.budgetMs ?? 150000
  const [sync] = await db
    .select()
    .from(youtubeSyncs)
    .where(
      and(
        eq(youtubeSyncs.userId, job.userId),
        inArray(youtubeSyncs.state, [...ACTIVE_SYNC_STATES]),
      ),
    )
    .orderBy(asc(youtubeSyncs.createdAt))
    .limit(1)
  if (!sync) return {}
  if (sync.state === 'waiting_quota' && (sync.resumeAt?.getTime() ?? 0) > now())
    return { waiting: 1 }
  const totals = { created: 0, added: 0, skipped: 0, renamed: 0, deleted: 0 }
  let steps = sync.steps
  // Every write is conditional on the sync still being active, so a user
  // cancellation stops the run at the next checkpoint.
  const save = async (
    patch: Partial<typeof youtubeSyncs.$inferInsert>,
  ): Promise<boolean> => {
    const updated = await db
      .update(youtubeSyncs)
      .set({ steps, ...patch })
      .where(
        and(
          eq(youtubeSyncs.id, sync.id),
          inArray(youtubeSyncs.state, [...ACTIVE_SYNC_STATES]),
        ),
      )
      .returning({ id: youtubeSyncs.id })
    return updated.length > 0
  }
  if (!(await save({ state: 'running', resumeAt: null, error: null })))
    return {}
  try {
    const ids = [sync.sourceAccountId, sync.targetAccountId].filter(
      (v): v is string => !!v,
    )
    const accounts = ids.length
      ? await db
          .select()
          .from(youtubeAccounts)
          .where(inArray(youtubeAccounts.id, ids))
      : []
    const source = accounts.find((a) => a.id === sync.sourceAccountId),
      target = accounts.find((a) => a.id === sync.targetAccountId)
    if (!source || !target)
      throw new Error('YouTube account was removed; start a new sync')
    if (target.kind !== 'oauth' || (sync.mode === 'full' && source.kind !== 'oauth'))
      throw new Error('YouTube sync needs signed-in accounts to write playlists')
    const auth = {
      source: await authFor(config, source, fetcher),
      target: await authFor(config, target, fetcher),
    }
    if (!steps) {
      steps = planSync(
        sync.mode,
        sync.existingPolicy,
        await listPlaylists(auth.source, source, fetcher),
        await listPlaylists(auth.target, target, fetcher),
        new Date(now()).toISOString().slice(0, 10),
      )
      if (!(await save({}))) return {}
    }
    const overBudget = () => now() - started > budget
    for (const step of steps) {
      if (step.done) continue
      if (overBudget()) {
        // Hand the remainder to the next worker batch instead of outliving it.
        return (await save({ state: 'pending' })) ? { ...totals, continued: 1 } : totals
      }
      if (step.op === 'delete') {
        const result = await call(
          auth.target,
          'DELETE',
          '/playlists',
          { id: step.playlistId },
          fetcher,
        )
        if (result.status >= 300 && result.status !== 404)
          throw new UpstreamError('YouTube DELETE /playlists', result.status)
        totals.deleted++
      } else if (step.op === 'rename') {
        const current = (
          await request(
            auth.target,
            'GET',
            '/playlists',
            { part: 'snippet', id: step.playlistId },
            fetcher,
          )
        )?.items?.[0]
        if (current) {
          // playlists.update replaces the snippet, so carry the other fields over.
          await request(
            auth.target,
            'PUT',
            '/playlists',
            { part: 'snippet' },
            fetcher,
            {
              id: step.playlistId,
              snippet: {
                title: step.to,
                description: current.snippet?.description ?? '',
                ...(current.snippet?.defaultLanguage
                  ? { defaultLanguage: current.snippet.defaultLanguage }
                  : {}),
              },
            },
          )
          totals.renamed++
        }
      } else {
        const reader = step.from === 'source' ? auth.source : auth.target,
          writer = step.from === 'source' ? auth.target : auth.source
        if (!step.targetPlaylistId && step.creating) {
          // A previous run may have created the playlist but stopped before
          // recording it. Every playlist that existed when the sync was planned
          // is referenced by a step or has a different title, so an
          // unreferenced same-titled playlist is the one that run created.
          const referenced = new Set(
            steps.flatMap((s) =>
              s.op === 'copy'
                ? [s.playlistId, s.targetPlaylistId]
                : [s.playlistId],
            ),
          )
          step.targetPlaylistId = (
            await listPlaylists(
              writer,
              step.from === 'source' ? target : source,
              fetcher,
            )
          ).find(
            (p) => !referenced.has(p.id) && p.title.trim() === step.title.trim(),
          )?.id
          if (step.targetPlaylistId) {
            step.created = true
            if (!(await save({}))) return totals
          }
        }
        if (!step.targetPlaylistId) {
          step.creating = true
          if (!(await save({}))) return totals
          const created = await request(
            writer,
            'POST',
            '/playlists',
            { part: 'snippet,status' },
            fetcher,
            {
              snippet: { title: step.title, description: step.description },
              status: { privacyStatus: step.privacy },
            },
          )
          step.targetPlaylistId = created.id as string
          step.created = true
          totals.created++
          if (!(await save({}))) return totals
        }
        // Add whatever the receiving playlist lacks, keeping repeated videos.
        const missing = new Map<string, number>()
        for (const id of await listVideoIds(reader, step.playlistId, fetcher))
          missing.set(id, (missing.get(id) ?? 0) + 1)
        for (const id of await listVideoIds(writer, step.targetPlaylistId, fetcher))
          missing.set(id, (missing.get(id) ?? 0) - 1)
        for (const [videoId, count] of missing)
          for (let i = 0; i < count; i++) {
            if (overBudget()) {
              return (await save({ state: 'pending' }))
                ? { ...totals, continued: 1 }
                : totals
            }
            const result = await call(
              writer,
              'POST',
              '/playlistItems',
              { part: 'snippet' },
              fetcher,
              {
                snippet: {
                  playlistId: step.targetPlaylistId,
                  resourceId: { kind: 'youtube#video', videoId },
                },
              },
            )
            // Deleted or private videos cannot be added; skip rather than fail.
            if (result.status === 404 || result.reason === 'videoNotFound' || result.reason === 'forbidden') {
              totals.skipped++
              continue
            }
            if (result.status >= 300)
              throw new UpstreamError('YouTube POST /playlistItems', result.status)
            step.added = (step.added ?? 0) + 1
            totals.added++
          }
      }
      step.done = true
      if (!(await save({}))) return totals
    }
    await save({ state: 'succeeded', finishedAt: new Date(now()) })
    return totals
  } catch (error) {
    if (error instanceof YoutubeQuotaError) {
      await save({
        state: 'waiting_quota',
        resumeAt: error.daily
          ? nextQuotaReset(now())
          : new Date(now() + 60000),
        error: error.daily
          ? 'Daily YouTube quota used up; resuming automatically after reset'
          : 'YouTube rate limit hit; retrying in a minute',
      })
      return { ...totals, quotaPaused: 1 }
    }
    const message =
      error instanceof UpstreamError ||
      (error instanceof Error && error.message.startsWith('YouTube'))
        ? error.message
        : 'YouTube sync failed'
    const final = job.attempts >= 3
    await save({
      state: final ? 'failed' : 'pending',
      error: message,
      ...(final ? { finishedAt: new Date(now()) } : {}),
    })
    throw error
  }
}

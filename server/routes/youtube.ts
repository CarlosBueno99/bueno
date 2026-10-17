import { createHash, randomBytes } from 'node:crypto'
import { and, desc, eq, inArray, or } from 'drizzle-orm'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import {
  oauthStates,
  users,
  youtubeAccounts,
  youtubeSyncs,
} from '../db/schema'
import { requireAdmin, type App, type Dependencies } from '../app'
import { dto } from '../db/serializers'
import { enqueue } from '../jobs/queue'
import {
  youtubeApiKeyInput,
  youtubeSyncInput,
  type YoutubeAccount,
} from '../../shared/contracts'
import {
  ACTIVE_SYNC_STATES,
  YOUTUBE_SCOPE,
  YoutubeQuotaError,
  authFor,
  exchangeGoogleCode,
  fetchChannel,
  listPlaylists,
  planSync,
  saveYoutubeAccount,
} from '../services/youtube'
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const accountDto = (row: typeof youtubeAccounts.$inferSelect): YoutubeAccount => ({
  _id: row.id,
  kind: row.kind,
  channelId: row.channelId,
  channelTitle: row.channelTitle,
  createdAt: row.createdAt.getTime(),
})
// Playlist sync spends the shared Google project quota, so it is admin-only.
export function registerYoutubeRoutes(app: App, deps: Dependencies) {
  const { db, config } = deps,
    fetcher = deps.fetcher ?? fetch
  const ownAccount = async (userId: string, id: string) => {
    const [account] = await db
      .select()
      .from(youtubeAccounts)
      .where(and(eq(youtubeAccounts.id, id), eq(youtubeAccounts.userId, userId)))
    if (!account)
      throw new HTTPException(404, { message: 'YouTube account not found' })
    return account
  }
  const checkPair = async (
    userId: string,
    input: z.infer<typeof youtubeSyncInput>,
  ) => {
    if (input.sourceAccountId === input.targetAccountId)
      throw new HTTPException(422, { message: 'Pick two different accounts' })
    const source = await ownAccount(userId, input.sourceAccountId),
      target = await ownAccount(userId, input.targetAccountId)
    if (target.kind !== 'oauth')
      throw new HTTPException(422, {
        message: 'The receiving account must be signed in with Google',
      })
    if (input.mode === 'full' && source.kind !== 'oauth')
      throw new HTTPException(422, {
        message: 'A full sync writes to both accounts; sign in to both',
      })
    if (target.channelId === source.channelId)
      throw new HTTPException(422, { message: 'Both accounts are the same channel' })
    return { source, target }
  }
  app.get('/api/youtube/accounts', async (c) => {
    const user = requireAdmin(c)
    return c.json(
      (
        await db
          .select()
          .from(youtubeAccounts)
          .where(eq(youtubeAccounts.userId, user.id))
          .orderBy(youtubeAccounts.createdAt)
      ).map(accountDto),
    )
  })
  app.post('/api/youtube/connect', async (c) => {
    const user = requireAdmin(c),
      identity = c.get('identity')!
    if (!config.googleClientId || !config.youtubeRedirectUri)
      throw new HTTPException(503, {
        message: 'YouTube sign-in is not configured',
      })
    const state = randomBytes(32).toString('base64url'),
      verifier = randomBytes(48).toString('base64url')
    await db.insert(oauthStates).values({
      hash: hash(state),
      userId: user.id,
      sessionId: identity.sessionId,
      verifier,
      expiresAt: new Date(Date.now() + 600000),
    })
    setCookie(c, 'bueno_youtube_state', hash(state), {
      httpOnly: true,
      secure: new URL(config.youtubeRedirectUri).protocol === 'https:',
      sameSite: 'Lax',
      path: '/api/youtube-callback',
      maxAge: 600,
    })
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    for (const [key, value] of Object.entries({
      client_id: config.googleClientId,
      response_type: 'code',
      redirect_uri: config.youtubeRedirectUri,
      scope: YOUTUBE_SCOPE,
      access_type: 'offline',
      // Always show the chooser so a second Google account can be added.
      prompt: 'consent select_account',
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }))
      url.searchParams.set(key, value)
    return c.json({ url: url.toString() })
  })
  app.get('/api/youtube-callback', async (c) => {
    const failure = (reason = 'youtube_auth_failed') =>
      c.redirect(`${config.origins[0]}/youtube?error=${reason}`)
    if (config.maintenance) return failure()
    const code = c.req.query('code'),
      state = c.req.query('state')
    if (
      !code ||
      !state ||
      state.length > 200 ||
      getCookie(c, 'bueno_youtube_state') !== hash(state)
    )
      return failure()
    deleteCookie(c, 'bueno_youtube_state', { path: '/api/youtube-callback' })
    const [pending] = await db
      .delete(oauthStates)
      .where(eq(oauthStates.hash, hash(state)))
      .returning()
    if (!pending || pending.expiresAt.getTime() < Date.now()) return failure()
    try {
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, pending.userId))
      const valid = deps.verifySession
        ? await deps.verifySession(user.clerkUserId, pending.sessionId)
        : false
      if (
        !valid ||
        !config.googleClientId ||
        !config.googleClientSecret ||
        !config.youtubeRedirectUri
      )
        return failure()
      const tokens = await exchangeGoogleCode(
        config,
        code,
        pending.verifier,
        fetcher,
      )
      const channel = await fetchChannel(
        { token: tokens.accessToken },
        { mine: true },
        fetcher,
      )
      if (!channel) return failure('youtube_no_channel')
      await saveYoutubeAccount(
        db,
        config,
        pending.userId,
        'oauth',
        channel,
        tokens.refreshToken,
      )
      return c.redirect(`${config.origins[0]}/youtube?youtube=connected`)
    } catch {
      return failure()
    }
  })
  app.post('/api/youtube/api-key', async (c) => {
    const user = requireAdmin(c),
      input = youtubeApiKeyInput.parse(await c.req.json())
    let channel
    try {
      channel = await fetchChannel(
        { key: input.apiKey },
        input.channel.startsWith('@')
          ? { forHandle: input.channel }
          : { id: input.channel },
        fetcher,
      )
    } catch (error) {
      throw new HTTPException(error instanceof YoutubeQuotaError ? 429 : 422, {
        message:
          error instanceof YoutubeQuotaError
            ? error.message
            : 'YouTube rejected that API key',
      })
    }
    if (!channel)
      throw new HTTPException(404, { message: 'YouTube channel not found' })
    const saved = await saveYoutubeAccount(
      db,
      config,
      user.id,
      'api_key',
      channel,
      input.apiKey,
    )
    return c.json(accountDto(saved), 201)
  })
  app.delete('/api/youtube/accounts/:id', async (c) => {
    const user = requireAdmin(c),
      id = z.string().uuid().parse(c.req.param('id'))
    await ownAccount(user.id, id)
    const [active] = await db
      .select({ id: youtubeSyncs.id })
      .from(youtubeSyncs)
      .where(
        and(
          eq(youtubeSyncs.userId, user.id),
          inArray(youtubeSyncs.state, [...ACTIVE_SYNC_STATES]),
          or(
            eq(youtubeSyncs.sourceAccountId, id),
            eq(youtubeSyncs.targetAccountId, id),
          ),
        ),
      )
    if (active)
      throw new HTTPException(409, {
        message: 'Cancel the running sync before removing this account',
      })
    await db.delete(youtubeAccounts).where(eq(youtubeAccounts.id, id))
    return c.json({ success: true })
  })
  // Dry run: reads both accounts (a few quota units) and returns the plan.
  app.post('/api/youtube/syncs/preview', async (c) => {
    const user = requireAdmin(c),
      input = youtubeSyncInput.parse(await c.req.json()),
      { source, target } = await checkPair(user.id, input)
    try {
      const sourceAuth = await authFor(config, source, fetcher),
        targetAuth = await authFor(config, target, fetcher)
      return c.json({
        steps: planSync(
          input.mode,
          input.existingPolicy,
          await listPlaylists(sourceAuth, source, fetcher),
          await listPlaylists(targetAuth, target, fetcher),
          new Date().toISOString().slice(0, 10),
        ),
      })
    } catch (error) {
      throw new HTTPException(502, {
        message:
          error instanceof Error && error.message.startsWith('YouTube')
            ? error.message
            : 'Could not read playlists from YouTube',
      })
    }
  })
  app.get('/api/youtube/syncs', async (c) => {
    const user = requireAdmin(c)
    return c.json(
      (
        await db
          .select()
          .from(youtubeSyncs)
          .where(eq(youtubeSyncs.userId, user.id))
          .orderBy(desc(youtubeSyncs.createdAt))
          .limit(10)
      ).map((row) => {
        const { userId, ...rest } = dto(row)
        return rest
      }),
    )
  })
  app.post('/api/youtube/syncs', async (c) => {
    const user = requireAdmin(c),
      input = youtubeSyncInput.parse(await c.req.json()),
      { target } = await checkPair(user.id, input)
    const deletes = input.mode === 'one_way' && input.existingPolicy === 'delete'
    if (deletes && input.confirmDelete?.trim() !== target.channelTitle.trim())
      throw new HTTPException(422, {
        message: `Type "${target.channelTitle}" to confirm deleting its playlists`,
      })
    const sync = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(youtubeSyncs)
        .values({
          userId: user.id,
          sourceAccountId: input.sourceAccountId,
          targetAccountId: input.targetAccountId,
          mode: input.mode,
          existingPolicy: input.mode === 'one_way' ? input.existingPolicy : 'keep',
        })
        .onConflictDoNothing()
        .returning()
      if (!created)
        throw new HTTPException(409, {
          message: 'A playlist sync is already in progress',
        })
      await enqueue(tx, user.id, 'youtube')
      return created
    })
    const { userId, ...rest } = dto(sync)
    return c.json(rest, 202)
  })
  app.post('/api/youtube/syncs/:id/cancel', async (c) => {
    const user = requireAdmin(c),
      id = z.string().uuid().parse(c.req.param('id'))
    const [cancelled] = await db
      .update(youtubeSyncs)
      .set({ state: 'failed', error: 'Cancelled', finishedAt: new Date() })
      .where(
        and(
          eq(youtubeSyncs.id, id),
          eq(youtubeSyncs.userId, user.id),
          inArray(youtubeSyncs.state, [...ACTIVE_SYNC_STATES]),
        ),
      )
      .returning({ id: youtubeSyncs.id })
    if (!cancelled)
      throw new HTTPException(404, { message: 'No active sync to cancel' })
    return c.json({ success: true })
  })
}

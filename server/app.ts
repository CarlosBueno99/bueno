import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z, ZodError } from 'zod'
import { and, desc, eq, inArray, or, sql, isNotNull } from 'drizzle-orm'
import type { Database } from './db/client'
import type { Config } from './config'
import type { Identity } from './auth/identity'
import {
  users,
  notes,
  locations,
  steamData,
  spotifyData,
  matches,
  jobs,
  websiteSettings,
} from './db/schema'
import { ensureUser, ownerUser } from './services/users'
import {
  accessibleLevels,
  canReadLocations,
  isAdmin,
  rank,
  canAssignRole,
} from './auth/policies'
import { dto, steamDto, spotifyDto, matchDto } from './db/serializers'
import { readSettings, saveSettings } from './services/settings'
import { noteInput, roleSchema, jobInput } from '../shared/contracts'
import { secretMatches } from './security/credentials'
import { locationInput } from './services/locations'
import { enqueue } from './jobs/queue'
import { registerSpotifyRoutes } from './routes/spotify'
import { registerSyncRoutes } from './routes/sync'
import { registerRealtimeRoutes } from './routes/realtime'
import { registerCsRoutes } from './routes/cs'
import { registerYoutubeRoutes } from './routes/youtube'
export interface Dependencies {
  db: Database
  config: Config
  authenticate: (request: Request) => Promise<Identity | null>
  fetcher?: typeof fetch
  verifySession?: (subject: string, sessionId: string) => Promise<boolean>
}
type Env = {
  Variables: {
    identity: Identity | null
    user: typeof users.$inferSelect | null
  }
}
export type App = Hono<Env>
export function requireUser(c: Context<Env>): typeof users.$inferSelect {
  const user = c.get('user')
  if (!user) throw new HTTPException(401, { message: 'Sign in required' })
  return user
}
export function requireAdmin(c: Context<Env>) {
  const user = requireUser(c)
  if (!isAdmin(user))
    throw new HTTPException(403, { message: 'Admin permission required' })
  return user
}
export function createApp(deps: Dependencies) {
  const { db, config } = deps,
    app = new Hono<Env>()
  app.use(
    '/api/*',
    cors({
      origin: config.origins,
      credentials: true,
      exposeHeaders: [
        'electric-offset',
        'electric-handle',
        'electric-schema',
        'electric-cursor',
        'electric-up-to-date',
      ],
    }),
  )
  app.use('/api/*', bodyLimit({ maxSize: 150000 }))
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin')
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) &&
      origin &&
      !config.origins.includes(origin)
    )
      throw new HTTPException(403, { message: 'Origin not allowed' })
    if (
      config.maintenance &&
      !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
    )
      throw new HTTPException(503, { message: 'Maintenance in progress' })
    // Shared-secret ingestion and OAuth state authentication have independent contracts.
    const skip = [
      '/api/location',
      '/api/spotify-callback',
      '/api/youtube-callback',
      '/api/health',
    ].includes(c.req.path)
    let identity: Identity | null = null
    if (!skip) {
      try {
        identity = await deps.authenticate(c.req.raw)
      } catch {
        throw new HTTPException(401, { message: 'Session verification failed' })
      }
    }
    c.set('identity', identity)
    c.set(
      'user',
      identity
        ? config.maintenance
          ? ((
              await db
                .select()
                .from(users)
                .where(eq(users.clerkUserId, identity.subject))
            )[0] ?? null)
          : await ensureUser(db, identity)
        : null,
    )
    c.header('Cache-Control', 'private, no-store')
    c.header('Vary', 'Authorization, Cookie, Origin')
    await next()
  })
  app.onError((error, c) => {
    if (error instanceof HTTPException)
      return c.json({ error: error.message }, error.status)
    if (error instanceof ZodError || error instanceof SyntaxError)
      return c.json(
        {
          error: 'Invalid request',
          ...(error instanceof ZodError
            ? {
                fields: error.issues.map((i) => ({
                  path: i.path.join('.'),
                  message: i.message,
                })),
              }
            : {}),
        },
        422,
      )
    console.error(
      JSON.stringify({
        event: 'request_failed',
        path: c.req.path,
        name: error.name,
      }),
    )
    return c.json({ error: 'Internal server error' }, 500)
  })
  const publicUser = (user: typeof users.$inferSelect | null) =>
    user
      ? {
          _id: user.id,
          name: user.name,
          email: user.email,
          image: user.image ?? undefined,
          role: user.role,
          onboardingComplete: user.onboardingComplete ?? undefined,
        }
      : null
  app.get('/api/health', (c) => c.json({ ok: true }))
  app.get('/api/me', (c) => c.json(publicUser(c.get('user'))))
  app.get('/api/me/permission', (c) => c.json(c.get('user')?.role ?? null))
  app.post('/api/users/ensure', async (c) => {
    const user = requireUser(c)
    const input = z
      .object({
        name: z.string().max(200).optional(),
        email: z.string().email().max(320).optional(),
        image: z.string().url().max(4096).optional(),
      })
      .strict()
      .parse(await c.req.json())
    const [updated] = await db
      .update(users)
      .set(input)
      .where(eq(users.id, user.id))
      .returning()
    return c.json(publicUser(updated))
  })
  app.patch('/api/users/me', async (c) => {
    const user = requireUser(c),
      input = z
        .object({
          name: z.string().max(200).optional(),
          image: z.string().url().optional(),
          onboardingComplete: z.boolean().optional(),
        })
        .strict()
        .parse(await c.req.json())
    const [updated] = await db
      .update(users)
      .set(input)
      .where(eq(users.id, user.id))
      .returning()
    return c.json(publicUser(updated))
  })
  app.get('/api/admin/users', async (c) => {
    requireAdmin(c)
    return c.json(
      (await db.select().from(users).orderBy(users.name)).map(publicUser),
    )
  })
  app.patch('/api/admin/users/:id/permission', async (c) => {
    const actor = requireAdmin(c),
      targetId = z.string().uuid().parse(c.req.param('id')),
      { role } = z
        .object({ role: roleSchema })
        .strict()
        .parse(await c.req.json())
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(984102)`)
      const [freshActor] = await tx
        .select()
        .from(users)
        .where(eq(users.id, actor.id))
      if (!freshActor)
        throw new HTTPException(401, { message: 'User unavailable' })
      const [target] = await tx
        .select()
        .from(users)
        .where(eq(users.id, targetId))
      if (!target) throw new HTTPException(404, { message: 'User not found' })
      if (!canAssignRole(freshActor.role, target.role, role))
        throw new HTTPException(403, {
          message: 'Permission change not allowed',
        })
      if (target.role === 'owner' && role !== 'owner') {
        const owners = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.role, 'owner'))
        if (owners.length === 1 || target.clerkUserId === config.ownerClerkId)
          throw new HTTPException(409, {
            message: 'Designated or last owner cannot be demoted',
          })
      }
      await tx.update(users).set({ role }).where(eq(users.id, targetId))
    })
    return c.json({ success: true })
  })
  app.get('/api/notes', async (c) => {
    const user = requireUser(c),
      levels = accessibleLevels(user.role)
    return c.json(
      (
        await db
          .select()
          .from(notes)
          .where(
            or(
              eq(notes.userId, user.id),
              levels.length ? inArray(notes.accessLevel, levels) : undefined,
            ),
          )
          .orderBy(desc(notes.createdAt), desc(notes.id))
      ).map(dto),
    )
  })
  app.post('/api/notes', async (c) => {
    const user = requireUser(c),
      input = noteInput.parse(await c.req.json())
    const note = await db.transaction(async (tx) => {
      const [actor] = await tx
        .select()
        .from(users)
        .where(eq(users.id, user.id))
        .for('share')
      if (
        !actor ||
        rank(actor.role) < 1 ||
        rank(input.accessLevel) > rank(actor.role)
      )
        throw new HTTPException(403, {
          message: 'Note access level not allowed',
        })
      const [created] = await tx
        .insert(notes)
        .values({ userId: actor.id, ...input })
        .returning()
      return created
    })
    return c.json(dto(note), 201)
  })
  app.delete('/api/notes/:id', async (c) => {
    const user = requireUser(c),
      noteId = z.string().uuid().parse(c.req.param('id'))
    await db.transaction(async (tx) => {
      const [actor] = await tx
        .select()
        .from(users)
        .where(eq(users.id, user.id))
        .for('share')
      if (!actor) throw new HTTPException(401, { message: 'User unavailable' })
      const [deleted] = await tx
        .delete(notes)
        .where(
          and(
            eq(notes.id, noteId),
            isAdmin(actor) ? undefined : eq(notes.userId, actor.id),
          ),
        )
        .returning({ id: notes.id })
      if (!deleted)
        throw new HTTPException(404, {
          message: 'Note not found or inaccessible',
        })
    })
    return c.json({ success: true })
  })
  app.get('/api/settings', async (c) =>
    c.json(await readSettings(db, requireUser(c).id)),
  )
  app.patch('/api/settings', async (c) => {
    await saveSettings(db, config, requireUser(c).id, await c.req.json())
    return c.json({ success: true })
  })
  app.get('/api/dashboard', async (c) => {
    const owner = await ownerUser(db, config.ownerClerkId),
      user = c.get('user')
    async function provider(userId: string | undefined) {
      if (!userId) return { steam: null, spotify: null }
      const [steam] = await db
          .select()
          .from(steamData)
          .where(eq(steamData.userId, userId)),
        [spotify] = await db
          .select()
          .from(spotifyData)
          .where(eq(spotifyData.userId, userId))
      return { steam: steamDto(steam), spotify: spotifyDto(spotify) }
    }
    const main = await provider(owner?.id),
      own = user?.id === owner?.id ? main : await provider(user?.id)
    return c.json({
      ownerId: owner?.id ?? null,
      steam: own.steam,
      spotify: own.spotify,
      ownerSteam: main.steam,
      ownerSpotify: main.spotify,
    })
  })
  app.get('/api/location/history', async (c) => {
    const user = requireUser(c),
      owner = await ownerUser(db, config.ownerClerkId),
      target = c.req.query('target') === 'owner' ? owner?.id : user.id
    if (!owner || !target || !canReadLocations(user, target, owner.id))
      throw new HTTPException(403, { message: 'Location access not allowed' })
    return c.json(
      (
        await db
          .select()
          .from(locations)
          .where(eq(locations.userId, target))
          .orderBy(desc(locations.insertedDate), desc(locations.id))
      ).map(dto),
    )
  })
  app.post('/api/location', async (c) => {
    let raw: any
    try {
      raw = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid arguments provided' }, 400)
    }
    if (!secretMatches(raw?.apiKey, config.locationApiKey))
      return c.json({ error: 'Unauthorized' }, 401)
    const parsed = locationInput.safeParse(raw)
    if (!parsed.success)
      return c.json({ error: 'Invalid arguments provided' }, 400)
    const owner = await ownerUser(db, config.ownerClerkId)
    if (!owner)
      return c.json({ error: 'Location owner is not configured' }, 500)
    if (![owner.id, config.locationLegacyOwnerId].includes(parsed.data.userId))
      return c.json({ error: 'User ID does not match configured owner' }, 400)
    const { apiKey, userId, ...data } = parsed.data,
      insertedDate = new Date()
    await db.insert(locations).values({
      ...data,
      userId: owner.id,
      insertedDate,
      displayName: data.full,
    })
    return c.json({
      success: true,
      data: { insertedDate: insertedDate.toISOString() },
    })
  })
  app.get('/api/cs/mine', async (c) =>
    c.json(
      (
        await db
          .select()
          .from(matches)
          .where(eq(matches.userId, requireUser(c).id))
          .orderBy(desc(matches.fetchedAt), desc(matches.id))
      ).map(matchDto),
    ),
  )
  app.get('/api/jobs', async (c) => {
    requireAdmin(c)
    return c.json(
      (
        await db.select().from(jobs).orderBy(desc(jobs.createdAt)).limit(50)
      ).map(dto),
    )
  })
  app.post('/api/jobs', async (c) => {
    const user = requireAdmin(c),
      input = jobInput.parse(await c.req.json())
    const result = await db.transaction(async (tx) => {
      const [actor] = await tx
        .select()
        .from(users)
        .where(eq(users.id, user.id))
        .for('share')
      if (!actor || !isAdmin(actor))
        throw new HTTPException(403, { message: 'Admin permission required' })
      const targets =
        input.kind === 'cs2' && !input.shareCode
          ? await tx
              .select({ id: users.id })
              .from(users)
              .innerJoin(websiteSettings, eq(websiteSettings.userId, users.id))
              .where(
                and(
                  eq(websiteSettings.hasShareCodeAuthToken, true),
                  isNotNull(websiteSettings.steamId),
                  isNotNull(websiteSettings.lastShareCode),
                ),
              )
          : []
      const created = []
      for (const target of targets.length ? targets : [actor]) {
        const job = await enqueue(tx, target.id, input.kind, input.shareCode)
        if (job) created.push(dto(job))
      }
      return created
    })
    if (!result.length)
      throw new HTTPException(409, { message: 'Job request already handled' })
    return c.json(result.length === 1 ? result[0] : { jobs: result }, 202)
  })
  registerSpotifyRoutes(app, deps)
  registerSyncRoutes(app, deps)
  registerRealtimeRoutes(app, deps)
  registerCsRoutes(app, deps)
  registerYoutubeRoutes(app, deps)
  app.all('/api/*', (c) => c.json({ error: 'API route not found' }, 404))
  return app
}

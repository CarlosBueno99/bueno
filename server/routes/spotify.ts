import { createHash, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { oauthStates } from '../db/schema'
import { requireUser, type App, type Dependencies } from '../app'
import { ownerUser } from '../services/users'
import { saveSpotifyToken } from '../services/settings'
import { providerFetch } from '../services/http'
import { createNowPlayingReader } from '../services/spotify'
import { enqueue } from '../jobs/queue'
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function registerSpotifyRoutes(app: App, deps: Dependencies) {
  const { db, config } = deps,
    nowPlaying = createNowPlayingReader(db, config, deps.fetcher)
  app.post('/api/spotify/connect', async (c) => {
    const user = requireUser(c),
      identity = c.get('identity')!
    if (!config.spotifyClientId || !config.spotifyRedirectUri)
      throw new HTTPException(503, {
        message: 'Spotify OAuth is not configured',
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
    setCookie(c, 'bueno_spotify_state', hash(state), {
      httpOnly: true,
      secure: new URL(config.spotifyRedirectUri).protocol === 'https:',
      sameSite: 'Lax',
      path: '/api/spotify-callback',
      maxAge: 600,
    })
    const url = new URL('https://accounts.spotify.com/authorize')
    for (const [key, value] of Object.entries({
      client_id: config.spotifyClientId,
      response_type: 'code',
      redirect_uri: config.spotifyRedirectUri,
      scope:
        'user-top-read user-read-recently-played user-read-currently-playing user-read-playback-state',
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }))
      url.searchParams.set(key, value)
    return c.json({ url: url.toString() })
  })
  app.get('/api/spotify-callback', async (c) => {
    const failure = () =>
      c.redirect(`${config.origins[0]}/admin?error=spotify_auth_failed`)
    if (config.maintenance) return failure()
    const code = c.req.query('code'),
      state = c.req.query('state')
    if (
      !code ||
      !state ||
      state.length > 200 ||
      getCookie(c, 'bueno_spotify_state') !== hash(state)
    )
      return failure()
    deleteCookie(c, 'bueno_spotify_state', { path: '/api/spotify-callback' })
    const [pending] = await db
      .delete(oauthStates)
      .where(eq(oauthStates.hash, hash(state)))
      .returning()
    if (!pending || pending.expiresAt.getTime() < Date.now()) return failure()
    try {
      const { users } = await import('../db/schema')
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, pending.userId))
      const valid = deps.verifySession
        ? await deps.verifySession(user.clerkUserId, pending.sessionId)
        : (() => false)()
      if (
        !valid ||
        !config.spotifyClientId ||
        !config.spotifyClientSecret ||
        !config.spotifyRedirectUri
      )
        return failure()
      const response = await providerFetch(
        'https://accounts.spotify.com/api/token',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${Buffer.from(`${config.spotifyClientId}:${config.spotifyClientSecret}`).toString('base64')}`,
          },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.spotifyRedirectUri,
            code_verifier: pending.verifier,
          }),
        },
        deps.fetcher,
      )
      if (!response.ok) return failure()
      const data = await response.json()
      if (typeof data.refresh_token !== 'string') return failure()
      await saveSpotifyToken(db, config, pending.userId, data.refresh_token)
      await enqueue(db, pending.userId, 'spotify')
      return c.redirect(`${config.origins[0]}/admin?spotify=connected`)
    } catch {
      return failure()
    }
  })
  app.get('/api/spotify/now-playing', async (c) => {
    const owner = await ownerUser(db, config.ownerClerkId),
      user = c.get('user')
    const target = c.req.query('target') === 'self' ? requireUser(c) : owner
    if (!target) return c.json(null)
    if (target.id !== owner?.id && target.id !== user?.id)
      throw new HTTPException(403)
    try {
      return c.json(await nowPlaying(target.id))
    } catch {
      return c.json(null)
    }
  })
}

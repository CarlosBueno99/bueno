import { readFile } from 'node:fs/promises'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { App, Dependencies } from '../app'
import { requireAdmin } from '../app'
import { enqueue } from '../jobs/queue'
import { dto } from '../db/serializers'
import { users } from '../db/schema'
import { eq } from 'drizzle-orm'
import { isAdmin } from '../auth/policies'
import { shareCodePattern } from '../../shared/contracts'
const codeSchema = z.string().regex(shareCodePattern)
export function normalizeDemo(raw: any) {
  const teamA = raw.teamA ?? { name: 'Team 1', score: 0 },
    teamB = raw.teamB ?? { name: 'Team 2', score: 0 },
    players: any[] =
      raw.players && typeof raw.players === 'object'
        ? Object.values(raw.players)
        : []
  const player = (p: any) => ({
    name: p.name,
    steamId: p.steamId,
    team: p.team?.name ?? '',
    kills: p.killCount ?? 0,
    deaths: p.deathCount ?? 0,
    assists: p.assistCount ?? 0,
    adr: p.averageDamagePerRound ?? 0,
    kast: p.kast ?? 0,
    hsp: p.headshotPercent ?? 0,
    rating: p.hltvRating2 ?? p.hltvRating ?? 0,
  })
  return {
    map: raw.mapName ?? 'Unknown Map',
    date: raw.date ?? null,
    duration: raw.duration ?? null,
    gameModeStr: raw.gameModeStr ?? '',
    teams: {
      team1: {
        name: teamA.name,
        score: teamA.score,
        players: players.filter((p) => p.team?.name === teamA.name).map(player),
      },
      team2: {
        name: teamB.name,
        score: teamB.score,
        players: players.filter((p) => p.team?.name === teamB.name).map(player),
      },
    },
    rounds: Array.isArray(raw.rounds)
      ? raw.rounds.map((r: any, i: number) => ({
          number: i + 1,
          winner: r.winnerName ?? null,
          winType: r.winType ?? null,
          duration: r.duration ?? null,
          score: { team1: r.teamAScore ?? null, team2: r.teamBScore ?? null },
        }))
      : [],
    economy: raw.playerEconomies ?? [],
    chatMessages: raw.chatMessages ?? [],
  }
}
export function registerCsRoutes(app: App, deps: Dependencies) {
  const queueForCaller = async (c: any, shareCode?: string) => {
    const user = requireAdmin(c)
    return deps.db.transaction(async (tx) => {
      const [actor] = await tx
        .select()
        .from(users)
        .where(eq(users.id, user.id))
        .for('share')
      if (!actor || !isAdmin(actor))
        throw new HTTPException(403, { message: 'Admin permission required' })
      return enqueue(tx, actor.id, 'cs2', shareCode)
    })
  }
  // Legacy GET triggers that enqueue jobs. Bearer-only, so not CSRF-reachable,
  // but GET should not change state: callers must move to POST /api/jobs.
  // Each use is logged so remaining callers are visible before removal.
  const deprecated = (c: Context) => {
    c.header('Deprecation', '@1792195200')
    c.header('Link', '</api/jobs>; rel="successor-version"')
    console.warn(
      JSON.stringify({ event: 'deprecated_endpoint', path: c.req.path }),
    )
  }
  app.get('/api/cs', async (c) => {
    if (!deps.config.demoJsonPath)
      return c.json({ error: 'Parsed demo has not been configured' }, 404)
    try {
      return c.json(
        normalizeDemo(
          JSON.parse(await readFile(deps.config.demoJsonPath, 'utf8')),
        ),
      )
    } catch {
      return c.json({ error: 'Parsed demo is unavailable' }, 404)
    }
  })
  app.get('/api/cs/download', async (c) => {
    deprecated(c)
    if (deps.config.maintenance)
      throw new HTTPException(503, { message: 'Maintenance in progress' })
    if (!c.req.header('authorization')?.startsWith('Bearer '))
      throw new HTTPException(401, {
        message: 'Bearer token required; use POST /api/jobs',
      })
    const shareCode = codeSchema.parse(c.req.query('shareCode')),
      job = await queueForCaller(c, shareCode)
    if (!job)
      throw new HTTPException(409, { message: 'CS2 job already handled' })
    return c.json({ job: dto(job) }, 202)
  })
  app.get('/api/cs/matches', async (c) => {
    deprecated(c)
    if (deps.config.maintenance)
      throw new HTTPException(503, { message: 'Maintenance in progress' })
    if (!c.req.header('authorization')?.startsWith('Bearer '))
      throw new HTTPException(401, {
        message: 'Bearer token required; use POST /api/jobs',
      })
    const job = await queueForCaller(c)
    return c.json({ job: job ? dto(job) : null }, 202)
  })
  app.post('/api/cs/archive', async (c) => {
    if (deps.config.maintenance)
      throw new HTTPException(503, { message: 'Maintenance in progress' })
    requireAdmin(c)
    if (!deps.config.cs2ArchiveEnabled)
      throw new HTTPException(503, { message: 'Demo archiving is not configured' })
    const data = z
        .object({ shareCode: codeSchema.optional() })
        .strict()
        .parse(await c.req.json()),
      job = await queueForCaller(c, data.shareCode)
    return c.json({ job: job ? dto(job) : null }, 202)
  })
}

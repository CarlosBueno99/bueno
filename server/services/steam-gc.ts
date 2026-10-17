import SteamUser from 'steam-user'
import GlobalOffensive from 'globaloffensive'
import { ShareCode } from 'globaloffensive-sharecode'
export interface EnrichedMatch {
  shareCode: string
  demoUrl?: string
  error?: string
  matchId?: string
  matchTime?: string
  teamScores?: number[]
  matchResult?: number
  targetPlayerTeam?: number
  playerStats?: {
    kills: number
    deaths: number
    assists: number
    headshots: number
    mvps: number
    score: number
  }
}
export function enrichMatches(
  codes: string[],
  steamId: string,
): Promise<EnrichedMatch[]> {
  const username = process.env.STEAM_USERNAME,
    password = process.env.STEAM_PASSWORD
  if (!username || !password)
    throw new Error('Worker Steam credentials are not configured')
  return new Promise((resolve, reject) => {
    const client = new SteamUser(),
      gc = new GlobalOffensive(client)
    let finished = false
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const finish = (error?: Error, results?: EnrichedMatch[]) => {
      if (finished) return
      finished = true
      for (const timer of timers) clearTimeout(timer)
      gc.removeAllListeners()
      client.removeAllListeners()
      client.on('error', () => {})
      try {
        client.logOff()
      } catch {}
      error ? reject(error) : resolve(results!)
    }
    const timeout = setTimeout(
      () => finish(new Error('Steam coordinator timed out')),
      120000,
    )
    timers.add(timeout)
    client.on('error', () => finish(new Error('Steam worker login failed')))
    gc.on('error', () => finish(new Error('Steam coordinator failed')))
    client.on('steamGuard', () =>
      finish(
        new Error(
          'Steam Guard authentication is required for worker credentials',
        ),
      ),
    )
    client.on('loggedOn', () => {
      client.setPersona(SteamUser.EPersonaState.Online)
      client.gamesPlayed([730])
    })
    gc.once('connectedToGC', async () => {
      try {
        const results: EnrichedMatch[] = []
        for (const shareCode of codes) {
          if (finished) return
          const result = await new Promise<EnrichedMatch>((resolveMatch) => {
            const decoded = new ShareCode(shareCode).decode()
            if (!decoded) throw new Error('Invalid share code')
            const handler = (list: any[]) => {
              const match = list?.find(
                (m) => m.matchid?.toString() === decoded.matchId.toString(),
              )
              if (!match) return
              clearTimeout(timer)
              timers.delete(timer)
              gc.removeListener('matchList', handler)
              const round = match.roundstatsall?.at(-1),
                ids: number[] = round?.reservation?.account_ids ?? [],
                idx = ids.indexOf(Number(BigInt(steamId) - 76561197960265728n))
              resolveMatch({
                shareCode,
                demoUrl: round?.map || undefined,
                matchId: match.matchid?.toString(),
                matchTime: match.matchtime
                  ? new Date(match.matchtime * 1000).toISOString()
                  : undefined,
                teamScores: round?.team_scores,
                matchResult: round?.match_result,
                targetPlayerTeam: idx < 0 ? undefined : idx < 5 ? 1 : 2,
                playerStats:
                  idx < 0
                    ? undefined
                    : {
                        kills: round.kills?.[idx] ?? 0,
                        deaths: round.deaths?.[idx] ?? 0,
                        assists: round.assists?.[idx] ?? 0,
                        headshots: round.enemy_headshots?.[idx] ?? 0,
                        mvps: round.mvps?.[idx] ?? 0,
                        score: round.scores?.[idx] ?? 0,
                      },
              })
            }
            const timer = setTimeout(() => {
              gc.removeListener('matchList', handler)
              timers.delete(timer)
              resolveMatch({
                shareCode,
                error: 'Demo URL unavailable or coordinator timed out',
              })
            }, 15000)
            timers.add(timer)
            gc.on('matchList', handler)
            gc.requestGame(shareCode)
          })
          results.push(result)
        }
        finish(undefined, results)
      } catch {
        finish(new Error('Steam match enrichment failed'))
      }
    })
    client.logOn({ accountName: username, password })
  })
}

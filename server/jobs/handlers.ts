import type { Database } from '../db/client'
import type { Config } from '../config'
import type { jobs } from '../db/schema'
import { refreshSpotify } from '../services/spotify'
import { refreshSteam } from '../services/steam'
import { runCs2 } from '../services/cs2'
import { runYoutubeSync } from '../services/youtube'
export function handleJob(
  db: Database,
  config: Config,
  job: typeof jobs.$inferSelect,
) {
  if (job.kind === 'spotify') return refreshSpotify(db, config, job.userId)
  if (job.kind === 'steam') return refreshSteam(db, config, job.userId)
  if (job.kind === 'youtube') return runYoutubeSync(db, config, job)
  return runCs2(db, config, job.userId, job.shareCode ?? undefined)
}

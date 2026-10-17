import { and, eq, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm'
import type { Database } from '../db/client'
import type { Config } from '../config'
import { users, websiteSettings, youtubeSyncs } from '../db/schema'
import { ownerUser } from '../services/users'
import { enqueue, schedules } from './queue'
export async function scheduleDueJobs(
  db: Database,
  config: Config,
  now = Date.now(),
) {
  const owner = await ownerUser(db, config.ownerClerkId)
  for (const kind of ['spotify', 'steam'] as const)
    if (owner)
      await enqueue(
        db,
        owner.id,
        kind,
        undefined,
        `${kind}:${owner.id}:${Math.floor(now / schedules[kind])}`,
      )
  const targets = await db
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
  for (const target of targets)
    await enqueue(
      db,
      target.id,
      'cs2',
      undefined,
      `cs2:${target.id}:${Math.floor(now / schedules.cs2)}`,
    )
  // Playlist syncs continue across batches and resume after quota resets.
  const syncs = await db
    .selectDistinct({ userId: youtubeSyncs.userId })
    .from(youtubeSyncs)
    .where(
      or(
        inArray(youtubeSyncs.state, ['pending', 'running']),
        and(
          eq(youtubeSyncs.state, 'waiting_quota'),
          or(isNull(youtubeSyncs.resumeAt), lte(youtubeSyncs.resumeAt, new Date(now))),
        ),
      ),
    )
  for (const sync of syncs) await enqueue(db, sync.userId, 'youtube')
}

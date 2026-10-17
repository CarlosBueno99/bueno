import { and, eq, lt } from 'drizzle-orm'
import type { Database } from '../db/client'
import { oauthStates } from '../db/schema'
type Provider = (typeof oauthStates.$inferSelect)['provider']
const TTL_MS = 600000
export async function createOAuthState(
  db: Database,
  state: Omit<typeof oauthStates.$inferInsert, 'expiresAt'> & {
    provider: Provider
  },
) {
  // Abandoned sign-ins are never consumed; prune them as new ones start.
  await db.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()))
  await db
    .insert(oauthStates)
    .values({ ...state, expiresAt: new Date(Date.now() + TTL_MS) })
}
/** Atomically consumes an unexpired state issued for this provider. */
export async function consumeOAuthState(
  db: Database,
  provider: Provider,
  hash: string,
) {
  const [pending] = await db
    .delete(oauthStates)
    .where(and(eq(oauthStates.hash, hash), eq(oauthStates.provider, provider)))
    .returning()
  return pending && pending.expiresAt.getTime() >= Date.now() ? pending : null
}

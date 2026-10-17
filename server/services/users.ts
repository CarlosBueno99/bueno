import { eq } from 'drizzle-orm'
import type { Database } from '../db/client'
import { users } from '../db/schema'
import type { Identity } from '../auth/identity'
export async function ensureUser(db: Database, identity: Identity) {
  // Hot path for every authenticated request: a single read once the row exists.
  const [existing] = await db
    .select()
    .from(users)
    .where(eq(users.clerkUserId, identity.subject))
  if (existing) return existing
  await db
    .insert(users)
    .values({
      clerkUserId: identity.subject,
      name: identity.name ?? '',
      email: identity.email ?? '',
      image: identity.image,
    })
    .onConflictDoNothing({ target: users.clerkUserId })
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.clerkUserId, identity.subject))
  return user
}
export async function ownerUser(db: Database, subject: string) {
  if (!subject) return null
  const [owner] = await db
    .select()
    .from(users)
    .where(eq(users.clerkUserId, subject))
  return owner?.role === 'owner' ? owner : null
}

import type { Access, Role } from '../../shared/contracts'
export type Actor = { id: string; role: Role }
const ranks: Record<Role, number> = {
  viewer: 0,
  editor: 1,
  admin: 2,
  owner: 3,
  relatives: -1,
}
export const rank = (role: Role) => ranks[role]
export const isAdmin = (actor: Actor) => rank(actor.role) >= 2
export const canReadNote = (
  actor: Actor,
  note: { userId: string; accessLevel: Access },
) => note.userId === actor.id || rank(actor.role) >= rank(note.accessLevel)
export const canReadLocations = (actor: Actor, target: string, owner: string) =>
  ['owner', 'relatives'].includes(actor.role) &&
  (target === actor.id || target === owner)
export const canAssignRole = (caller: Role, current: Role, next: Role) =>
  ranks[caller] >= 2 &&
  (!(current === 'owner' || next === 'owner') || caller === 'owner')
export const accessibleLevels = (role: Role): Access[] =>
  (['viewer', 'editor', 'admin', 'owner'] as Access[]).filter(
    (level) => rank(level) <= rank(role),
  )

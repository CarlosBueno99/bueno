import type { Actor } from '../auth/policies'
import { accessibleLevels } from '../auth/policies'
import { HTTPException } from 'hono/http-exception'
export interface ShapeDefinition {
  table: string
  columns: string
  where: string
  params: Record<string, string>
  scope: string
}
export function defineShape(
  name: string,
  actor: Actor | null,
  ownerId: string | null,
): ShapeDefinition {
  const publicFeed = name.startsWith('public-')
  if (!publicFeed && !actor)
    throw new HTTPException(401, { message: 'Sign in required' })
  const subject = publicFeed ? ownerId : actor?.id
  if (!subject) throw new HTTPException(404, { message: 'Feed unavailable' })
  let table: string,
    columns: string,
    where = 'user_id = $1',
    params: Record<string, string> = { '1': subject }
  switch (name) {
    case 'me':
      table = 'users'
      columns = 'id,role'
      where = 'id = $1'
      break
    case 'settings':
      table = 'website_settings'
      columns = 'user_id,updated_at'
      break
    case 'steam':
    case 'public-steam':
      table = 'steam_data'
      columns = 'user_id,last_updated'
      break
    case 'spotify':
    case 'public-spotify':
      table = 'spotify_data'
      columns = 'user_id,last_updated'
      break
    case 'notes': {
      table = 'private_notes'
      columns = 'id,user_id,access_level,updated_at'
      const levels = accessibleLevels(actor!.role)
      if (levels.length) {
        where = `user_id = $1 OR access_level IN (${levels.map((_, i) => `$${i + 2}`).join(',')})`
        params = {
          '1': subject,
          ...Object.fromEntries(levels.map((v, i) => [String(i + 2), v])),
        }
      }
      break
    }
    case 'locations':
    case 'owner-locations': {
      if (!['owner', 'relatives'].includes(actor!.role))
        throw new HTTPException(403, { message: 'Location access not allowed' })
      if (name === 'owner-locations') {
        if (!ownerId) throw new HTTPException(404)
        params = { '1': ownerId }
      }
      table = 'locations'
      columns = 'id,user_id,inserted_date'
      break
    }
    case 'matches':
      table = 'cs2_matches'
      columns =
        'id,user_id,demo_url_status,archive_status,demo_url_last_attempt_at,archive_last_attempt_at'
      break
    case 'jobs':
      if (!['owner', 'admin'].includes(actor!.role))
        throw new HTTPException(403)
      table = 'jobs'
      columns = 'id,user_id,state,attempts,finished_at'
      where = 'TRUE'
      params = {}
      break
    default:
      throw new HTTPException(404, { message: 'Unknown feed' })
  }
  return {
    table,
    columns,
    where,
    params,
    scope: JSON.stringify([
      name,
      publicFeed ? 'public' : actor!.id,
      publicFeed ? '' : actor!.role,
      params,
    ]),
  }
}

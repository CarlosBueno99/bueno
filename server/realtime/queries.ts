import { getTableColumns, type Table } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { rawSql } from '@neon/realtime/server'
import type { Identity } from '../auth/identity'
import type { Actor } from '../auth/policies'
import * as schema from '../db/schema'

export type LiveRow = Record<string, unknown>
// Identifiers come exclusively from our schema and this allowlist, never a URL.
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
function columns(table: Table, alias: string, prefix = '', only?: string[]) {
  return Object.entries(getTableColumns(table)).filter(([key]) => !only || only.includes(key))
    .map(([key, column]) => `${alias}.${quote(column.name)} AS ${quote(prefix + key)}`).join(', ')
}
const publicFields = ['id', 'name', 'email', 'image', 'role', 'onboardingComplete']
const roleRank = (value: string) => `(CASE ${value} WHEN 'viewer' THEN 0 WHEN 'editor' THEN 1 WHEN 'admin' THEN 2 WHEN 'owner' THEN 3 ELSE -1 END)`
export const liveResources = ['me', 'dashboard', 'notes', 'settings', 'locations-self', 'locations-owner', 'matches', 'jobs', 'admin-users'] as const
export type LiveResource = typeof liveResources[number]

/** Full typed rows; role/owner joins stay live for existing capabilities. */
export function liveQuery(name: string, identity: Identity | null, actor: Actor | null, ownerSubject: string) {
  const params: string[] = []
  const bind = (value: string) => { params.push(value); return `$${params.length}` }
  if (!liveResources.includes(name as LiveResource)) throw new HTTPException(404, { message: 'Unknown live resource' })
  if (!['dashboard', 'me'].includes(name) && (!actor || !identity)) throw new HTTPException(401, { message: 'Sign in required' })
  if (['locations-self', 'locations-owner'].includes(name) && !['owner', 'relatives'].includes(actor!.role))
    throw new HTTPException(403, { message: 'Location access not allowed' })
  if (['jobs', 'admin-users'].includes(name) && !['owner', 'admin'].includes(actor!.role))
    throw new HTTPException(403, { message: 'Admin permission required' })
  const subject = bind(identity?.subject ?? '')
  const actorWhere = `a.clerk_user_id = ${subject}`
  const list = (selection: string, from: string, where: string, order: string, limit = '') =>
    `SELECT ${selection} FROM ${from} WHERE ${where} ORDER BY ${order} ${limit}`
  let sql: string
  switch (name) {
    case 'me':
      sql = `SELECT ${columns(schema.users, 'a', '', publicFields)} FROM users a WHERE ${actorWhere}`
      break
    case 'dashboard': {
      const owner = bind(ownerSubject)
      sql = `SELECT o.id AS "ownerId", ${columns(schema.steamData, 's', 'steam_')}, ${columns(schema.spotifyData, 'p', 'spotify_')}, ${columns(schema.steamData, 'os', 'ownerSteam_')}, ${columns(schema.spotifyData, 'op', 'ownerSpotify_')} FROM (SELECT 1 AS anchor) anchor LEFT JOIN users a ON ${actorWhere} LEFT JOIN users o ON o.clerk_user_id = ${owner} AND o.role = 'owner' LEFT JOIN steam_data s ON s.user_id = a.id LEFT JOIN spotify_data p ON p.user_id = a.id LEFT JOIN steam_data os ON os.user_id = o.id LEFT JOIN spotify_data op ON op.user_id = o.id`
      break
    }
    case 'notes':
      sql = list(columns(schema.notes, 'n'), `private_notes n JOIN users a ON ${actorWhere}`, `n.user_id = a.id OR ${roleRank('a.role')} >= ${roleRank('n.access_level')}`, 'n.created_at DESC, n.id DESC')
      break
    case 'settings':
      sql = `SELECT s.steam_id AS "steamId", s.steam_username AS "steamUsername", s.last_share_code AS "lastShareCode", s.has_steam_api_key AS "hasSteamApiKey", s.has_share_code_auth_token AS "hasShareCodeAuthToken", s.is_connected AS "isConnected", p.last_updated AS "lastDataUpdate" FROM users a LEFT JOIN website_settings s ON s.user_id = a.id LEFT JOIN spotify_data p ON p.user_id = a.id WHERE ${actorWhere}`
      break
    case 'locations-self':
    case 'locations-owner': {
      const owner = bind(ownerSubject)
      sql = list(columns(schema.locations, 'l'), `locations l JOIN users a ON ${actorWhere} JOIN users o ON o.clerk_user_id = ${owner} AND o.role = 'owner'`, `a.role IN ('owner','relatives') AND l.user_id = ${name === 'locations-owner' ? 'o' : 'a'}.id`, 'l.inserted_date DESC, l.id DESC')
      break
    }
    case 'matches':
      sql = list(columns(schema.matches, 'm'), `cs2_matches m JOIN users a ON ${actorWhere}`, 'm.user_id = a.id', 'm.fetched_at DESC, m.id DESC')
      break
    case 'jobs':
      sql = list(columns(schema.jobs, 'j'), `jobs j JOIN users a ON ${actorWhere}`, `a.role IN ('owner','admin')`, 'j.created_at DESC, j.id DESC', 'LIMIT 50')
      break
    case 'admin-users':
      sql = list(columns(schema.users, 'u', '', publicFields), `users u JOIN users a ON ${actorWhere}`, `a.role IN ('owner','admin')`, 'u.name, u.id')
      break
    default: throw new HTTPException(404)
  }
  return rawSql<LiveRow>(sql, params)
}

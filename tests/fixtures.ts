import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as schema from '../server/db/schema'
import type { Database } from '../server/db/client'
import type { Config } from '../server/config'
import { createApp } from '../server/app'
export const testConfig: Config = {
  ownerClerkId: 'user_owner',
  origins: ['http://localhost:5173'],
  credentialKeys: { v1: Buffer.alloc(32, 7).toString('base64') },
  credentialKeyVersion: 'v1',
  syncSigningSecret: 'synthetic-signing-key-for-tests-only',
  electricUrl: 'http://localhost:5133',
  electricSecret: 'synthetic-electric-secret',
  locationApiKey: 'synthetic-location-key',
  locationLegacyOwnerId: 'legacy-owner',
  spotifyClientId: 'synthetic-client',
  spotifyClientSecret: 'synthetic-secret',
  spotifyRedirectUri: 'http://localhost:3000/api/spotify-callback',
  googleClientId: 'synthetic-google-client',
  googleClientSecret: 'synthetic-google-secret',
  youtubeRedirectUri: 'http://localhost:3000/api/youtube-callback',
  maintenance: false,
}
export async function fixture(
  fetcher?: typeof fetch,
  overrides: Partial<Config> = {},
) {
  const pg = new PGlite(),
    db = drizzle(pg, { schema }) as unknown as Database
  for (const migration of ['0000_initial', '0002_youtube_sync'])
    await pg.exec(await readFile(resolve(`drizzle/${migration}.sql`), 'utf8'))
  const [owner, editor, viewer, relative, admin] = await db
    .insert(schema.users)
    .values([
      { clerkUserId: 'user_owner', role: 'owner', name: 'Owner' },
      { clerkUserId: 'user_editor', role: 'editor', name: 'Editor' },
      { clerkUserId: 'user_viewer', role: 'viewer', name: 'Viewer' },
      { clerkUserId: 'user_relative', role: 'relatives', name: 'Relative' },
      { clerkUserId: 'user_admin', role: 'admin', name: 'Admin' },
    ])
    .returning()
  const authenticate = async (request: Request) => {
    const subject = request.headers.get('authorization')?.replace('Bearer ', '')
    return subject ? { subject, sessionId: `session_${subject}` } : null
  }
  const app = createApp({
    db,
    config: { ...testConfig, ...overrides },
    authenticate,
    fetcher,
    verifySession: async (subject, session) => session === `session_${subject}`,
  })
  const request = (
    path: string,
    subject?: string,
    method = 'GET',
    body?: unknown,
    headers?: Record<string, string>,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(subject ? { authorization: `Bearer ${subject}` } : {}),
        'content-type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  return { pg, db, app, owner, editor, viewer, relative, admin, request }
}

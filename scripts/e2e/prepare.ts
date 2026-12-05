import { createClerkClient } from '@clerk/backend'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createDatabase } from '../../server/db/client'
import { sourceTables, type IdentityMap, type Snapshot, deterministicId } from '../migration/transform'
import { importSnapshot, reconcileSnapshot, retrieveArchives } from '../migration/import'
import type { Config } from '../../server/config'

async function main() {
  const [branchFile, envFile, fixtureFile] = process.argv.slice(2)
  if (!branchFile || !envFile || !fixtureFile) throw new Error('Usage: prepare.ts BRANCH_JSON ENV_FILE FIXTURE_JSON')
  if (!process.env.CLERK_SECRET_KEY?.startsWith('sk_test_')) throw new Error('E2E requires a Clerk development instance')
  if (!process.env.NEON_REALTIME_URL || !process.env.NEON_REALTIME_SECRET) throw new Error('Managed Neon Realtime configuration is required')
  const branch = JSON.parse(await readFile(branchFile, 'utf8'))
  if (branch.branch?.name !== 'railway-migration-e2e') throw new Error('Use the isolated schema-only E2E branch')
  const direct = new URL(branch.connection_uris[0].connection_uri)
  direct.hostname = direct.hostname.replace('-pooler.', '.')
  direct.searchParams.set('sslmode', 'verify-full')
  const pooled = new URL(direct)
    pooled.hostname = pooled.hostname.replace(/^(ep-[^.]+)\./, '$1-pooler.')
  const { db, pool } = createDatabase(direct.toString())
  const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
  const run = randomUUID(), created: string[] = []
  try {
    const occupied = await pool.query('select count(*)::int as count from users')
    if (occupied.rows[0].count) throw new Error('E2E preparation requires an empty test branch')
    const actors: Record<string, { subject: string; id: string; email: string; role: string; legacy: string }> = {}
    for (const role of ['owner', 'editor', 'viewer'] as const) {
      const email = `bueno-${run}-${role}+clerk_test@example.com`
      const user = await clerk.users.createUser({ emailAddress: [email], firstName: `E2E ${role}`, skipPasswordRequirement: true, privateMetadata: { buenoE2ERun: run } })
      created.push(user.id)
      const legacy = `e2e-${run}-${role}`
      actors[role] = { subject: user.id, id: deterministicId('users', legacy), email, role, legacy }
    }
    const keys = { v1: randomBytes(32).toString('base64') }
    const config: Config = {
      ownerClerkId: actors.owner.subject,
      origins: ['https://web-production-10186.up.railway.app'],
      credentialKeys: keys, credentialKeyVersion: 'v1',
      locationApiKey: randomBytes(32).toString('hex'), maintenance: false,
      cs2ArchiveEnabled: false,
    }
    const input = Object.fromEntries(sourceTables.map(t => [t, []])) as unknown as Snapshot
    const identities: IdentityMap = {}
    const now = Date.now()
    for (const role of ['owner', 'editor', 'viewer'] as const) {
      const actor = actors[role]
      input.users.push({ _id: actor.legacy, _creationTime: now, name: `E2E ${role}`, email: actor.email, tokenIdentifier: `explicitly-reviewed|${actor.subject}` })
      input.permissions.push({ _id: `permission-${actor.legacy}`, _creationTime: now, userId: actor.legacy, role })
      identities[actor.legacy] = { clerkUserId: actor.subject, role }
    }
    const row = (table: string) => ({ _id: `${table}-${run}`, _creationTime: now, userId: actors.owner.legacy })
    input.websiteSettings.push({ ...row('settings'), locationApiPassword: 'synthetic-retained-location-secret' })
    input.steamData.push({ ...row('steam'), recentGames: [], csStats: { kills: 0, deaths: 1, timePlayed: 2, wins: 3 }, lastUpdated: now })
    input.spotifyData.push({ ...row('spotify'), topArtists: [], topGenres: [], recentlyPlayedTracks: [], lastUpdated: now })
    input.privateNotes.push({ ...row('note'), title: 'Imported owner-only E2E note', content: 'Must stay private', accessLevel: 'owner', createdAt: now, updatedAt: now })
    input.locations.push({ ...row('location'), url: 'https://maps.apple.com', latitude: 0, longitude: 0, altitude: 0, insertedDate: new Date(now).toISOString(), displayName: 'Imported synthetic point' })
    input.cs2Matches.push({ ...row('match'), steamId: '76561198000000000', shareCode: 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE', fetchedAt: now, matchTime: new Date(now).toISOString(), teamScores: [0, 13], playerStats: { kills: 0, deaths: 0, assists: 0, headshots: 0, mvps: 0, score: 0 } })
    input.tasks.push({ ...row('task'), text: 'Retained synthetic task', isCompleted: false })
    input.cs2Demos.push({ _id: `demo-${run}`, _creationTime: now, fileId: 'synthetic-file-reference', parsedJson: { synthetic: true }, createdAt: now })
    const dataset = `railway-e2e-${run}`
    await importSnapshot(db, config, dataset, input, identities, actors.owner.subject)
    await importSnapshot(db, config, dataset, input, identities, actors.owner.subject)
    const reconciliation = await reconcileSnapshot(db, config, dataset, input, identities, actors.owner.subject)
    if (!reconciliation.ok) throw new Error('E2E import reconciliation failed')
    if ((await retrieveArchives(db, config, dataset)).length !== 2) throw new Error('Retained archive verification failed')
    const env: Record<string, string> = {
      DATABASE_URL: pooled.toString(), DATABASE_DIRECT_URL: direct.toString(),
      CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
      VITE_CLERK_PUBLISHABLE_KEY: process.env.VITE_CLERK_PUBLISHABLE_KEY!,
      OWNER_CLERK_USER_ID: config.ownerClerkId, FRONTEND_URL: config.origins[0],
      CREDENTIAL_KEYS: JSON.stringify(keys), CREDENTIAL_KEY_VERSION: 'v1',
      NEON_REALTIME_URL: process.env.NEON_REALTIME_URL!,
      NEON_REALTIME_SECRET: process.env.NEON_REALTIME_SECRET!,
      NEON_REALTIME_DATABASE: 'neondb', LOCATION_API_KEY: config.locationApiKey!,
      E2E_BASE_URL: config.origins[0], E2E_FIXTURE_FILE: fixtureFile,
      E2E_BRANCH_ID: branch.branch.id, E2E_NEON_PROJECT_ID: 'snowy-heart-72101761',
      E2E_RAILWAY_PROJECT_ID: '1a7f0959-e76d-46a2-af3f-c1c13ad8f94e',
      E2E_RAILWAY_ENVIRONMENT_ID: '1177f109-341a-4186-ad9e-7c0cf86f9742',
      E2E_WORKER_SERVICE_ID: '0231bcb9-20c0-4b9e-8631-9b5a29d467dd',
    }
    if (Object.values(env).some(v => !v || /['\r\n]/.test(v))) throw new Error('Environment file value invalid')
    await writeFile(envFile, Object.entries(env).map(([k,v]) => `${k}='${v}'`).join('\n') + '\n', { mode: 0o600, flag: 'wx' })
    await writeFile(fixtureFile, JSON.stringify({ run, dataset, actors, branchId: branch.branch.id, databaseHost: direct.hostname }), { mode: 0o600, flag: 'wx' })
    console.log(JSON.stringify({ event: 'e2e_prepared', branchId: branch.branch.id, sourceTables: sourceTables.length, reconciliation: 'zero differences', actors: Object.keys(actors), retainedArchives: 2 }))
  } catch (error) {
    // Remove only the synthetic accounts created by this failed preparation.
    for (const id of created) await clerk.users.deleteUser(id).catch(() => {})
    throw error
  } finally { await pool.end() }
}
main().catch((error) => {
  console.error(JSON.stringify({ event: 'e2e_prepare_failed', name: error.name, message: error.errors?.map((e: { code: string }) => e.code) ?? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, '<redacted>') }))
  process.exitCode = 1
})

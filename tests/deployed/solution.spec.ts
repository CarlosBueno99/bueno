import { test, expect, type Page, type BrowserContext, type APIResponse } from '@playwright/test'
import { createClerkClient } from '@clerk/backend'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createDatabase } from '../../server/db/client'
import { decryptCredential } from '../../server/security/credentials'

type Actor = { subject: string; id: string; email: string; role: string }
type Fixture = { run: string; dataset: string; branchId: string; databaseHost: string; actors: Record<'owner' | 'editor' | 'viewer', Actor> }
let fixture: Fixture
let database: ReturnType<typeof createDatabase>
let clerk: ReturnType<typeof createClerkClient>
let testingToken: string
let syntheticDeploymentConfirmed = false
const contexts: BrowserContext[] = []
const runtimeNotes: string[] = [], runtimeLocations: string[] = [], runtimeJobs: string[] = []
let originalSteamKey: string | null | undefined

test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  for (const key of ['E2E_BASE_URL', 'E2E_FIXTURE_FILE', 'E2E_BRANCH_ID', 'DATABASE_DIRECT_URL', 'CLERK_SECRET_KEY', 'CREDENTIAL_KEYS'])
    if (!process.env[key]) throw new Error(`${key} is required for deployed E2E`)
  if (!process.env.CLERK_SECRET_KEY!.startsWith('sk_test_')) throw new Error('Use a Clerk development instance')
  fixture = JSON.parse(await readFile(process.env.E2E_FIXTURE_FILE!, 'utf8'))
  if (fixture.branchId !== process.env.E2E_BRANCH_ID || new URL(process.env.DATABASE_DIRECT_URL!).hostname !== fixture.databaseHost)
    throw new Error('E2E fixture does not match the isolated database')
  database = createDatabase(process.env.DATABASE_DIRECT_URL!)
  const check = await database.pool.query('select count(*)::int as count from migration_rows where dataset=$1', [fixture.dataset])
  if (!check.rows[0].count) throw new Error('Synthetic migration fixture is missing')
  const deployed = await fetch(new URL('/api/dashboard', process.env.E2E_BASE_URL), { signal: AbortSignal.timeout(30000) })
  if (!deployed.ok || (await deployed.json()).ownerId !== fixture.actors.owner.id)
    throw new Error('Deployment does not use the synthetic E2E dataset; refusing fixture mutations or service restarts')
  syntheticDeploymentConfirmed = true
  clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
  testingToken = (await clerk.testingTokens.createTestingToken()).token
})

test.afterAll(async () => {
  // Close actual subscriptions before restoring fixtures so idle shutdown can occur.
  for (const context of contexts) await context.close()
  if (!database || !fixture) return
  if (!syntheticDeploymentConfirmed) { await database.pool.end(); return }
  try {
    for (const [table, ids] of [['private_notes', runtimeNotes], ['locations', runtimeLocations], ['jobs', runtimeJobs]] as const)
      if (ids.length) await database.pool.query(`delete from ${table} where id = any($1::uuid[])`, [ids])
    await database.pool.query('update users set role=$1 where id=$2 and clerk_user_id=$3', ['editor', fixture.actors.editor.id, fixture.actors.editor.subject])
    if (originalSteamKey !== undefined) {
      await database.pool.query('update integration_credentials set steam_api_key=$1 where user_id=$2', [originalSteamKey, fixture.actors.owner.id])
      await database.pool.query('update website_settings set has_steam_api_key=$1 where user_id=$2', [!!originalSteamKey, fixture.actors.owner.id])
    }
  } finally { await database.pool.end() }
})

async function signIn(context: BrowserContext, page: Page, role: keyof Fixture['actors']) {
  contexts.push(context)
  // Clerk's supported testing token bypasses bot detection; requests remain real.
  await context.route(/https:\/\/[^/]+\.clerk\.accounts\.dev\//, async route => {
    const url = new URL(route.request().url())
    url.searchParams.set('__clerk_testing_token', testingToken)
    await route.continue({ url: url.toString() })
  })
  await page.goto('/')
  await page.waitForFunction(() => (window as any).Clerk?.loaded === true)
  const ticket = await clerk.signInTokens.createSignInToken({ userId: fixture.actors[role].subject, expiresInSeconds: 60 })
  await page.evaluate(async token => {
    const client = (window as any).Clerk
    const result = await client.client.signIn.create({ strategy: 'ticket', ticket: token })
    if (result.status !== 'complete') throw new Error('Clerk test sign-in did not complete')
    await client.setActive({ session: result.createdSessionId })
  }, ticket.token)
  await expect.poll(async () => (await request(page, '/api/me')).body?.role).toBe(role)
}

async function request(page: Page, path: string, method = 'GET', data?: unknown) {
  return page.evaluate(async ({ path, method, data }) => {
    const token = await (window as any).Clerk?.session?.getToken()
    const response = await fetch(path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    const text = await response.text()
    return { status: response.status, headers: Object.fromEntries(response.headers), body: text ? JSON.parse(text) : null }
  }, { path, method, data })
}

test('deployed dashboard and authorized Electric feeds expose imported snapshots without private data', async ({ page, request: api }) => {
  test.setTimeout(180000)
  // Railway's first cold request may return a gateway error while the container
  // wakes. Poll bounded readiness instead of making an idle preview a flaky test.
  await expect.poll(async () => {
    try { return (await api.get('/api/health', { timeout: 15000 })).status() }
    catch { return 0 }
  }, { timeout: 60000, intervals: [1000] }).toBe(200)
  const publicData = await api.get('/api/dashboard')
  expect(publicData.status()).toBe(200)
  expect((await publicData.json()).ownerId).toBe(fixture.actors.owner.id)
  expect((await api.get('/api/notes')).status()).toBe(401)
  expect((await api.get('/api/settings')).status()).toBe(401)
  expect((await api.get('/api/does-not-exist')).status()).toBe(404)
  let sync!: APIResponse
  await expect.poll(async () => {
    try {
      sync = await api.get('/api/sync/public-steam?offset=-1', { timeout: 15000 })
      return sync.status()
    } catch { return 0 }
  }, { timeout: 60000, intervals: [1000] }).toBe(200)
  expect(sync.headers()['electric-handle']).toBeTruthy()
  expect(sync.headers()['cache-control']).toContain('no-store')
  const changes = (await sync.json()).filter((m: any) => m.value)
  expect(changes.some((m: any) => m.value.user_id === fixture.actors.owner.id)).toBe(true)
  for (const m of changes) expect(Object.keys(m.value).sort()).toEqual(['last_updated', 'user_id'])
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible()
  await expect(page.getByText('Loading data...', { exact: true })).toHaveCount(0)
})

test('real Clerk sessions and Electric notifications converge notes across two browser tabs', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL })
  const page = await context.newPage()
  await signIn(context, page, 'editor')
  const other = await context.newPage()
  const notifications: { id: string; operation: string }[] = []
  other.on('response', async response => {
    if (!response.url().includes('/api/sync/notes?') || response.status() !== 200) return
    try {
      const messages = await response.json()
      for (const message of messages)
        if (message.value?.id && message.headers?.operation)
          notifications.push({ id: message.value.id, operation: message.headers.operation })
    } catch {}
  })
  await page.goto('/editor')
  await other.goto('/editor')
  await expect(page.getByLabel('Title')).toBeVisible()
  await expect(other.getByLabel('Title')).toBeVisible()
  const feed = await request(page, '/api/sync/notes?offset=-1')
  expect(feed.status).toBe(200)
  expect(JSON.stringify(feed.body)).not.toContain('Must stay private')
  const title = `Live note ${fixture.run}`
  await page.getByLabel('Title').fill(title)
  await page.getByLabel('Content').fill('Deployed browser → Hono → Neon → Electric → second browser')
  await page.getByLabel('Minimum access level').selectOption('editor')
  await page.getByRole('button', { name: 'Create Note', exact: true }).click()
  await expect(other.getByRole('heading', { name: title })).toBeVisible()
  const persisted = await database.pool.query('select id, user_id from private_notes where title=$1 and user_id=$2', [title, fixture.actors.editor.id])
  expect(persisted.rows).toHaveLength(1)
  runtimeNotes.push(persisted.rows[0].id)
  await expect.poll(() => notifications.some(n => n.id === persisted.rows[0].id && n.operation === 'insert')).toBe(true)
  const snapshot = await request(other, '/api/notes')
  expect(snapshot.body.some((n: any) => n._id === persisted.rows[0].id)).toBe(true)
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(other.getByRole('heading', { name: title })).toHaveCount(0)
  await expect.poll(() => notifications.some(n => n.id === persisted.rows[0].id && n.operation === 'delete')).toBe(true)
  expect((await database.pool.query('select id from private_notes where id=$1', [persisted.rows[0].id])).rows).toHaveLength(0)
  await context.close()
})

test('credential writes are encrypted, location ingress preserves zero values, and viewers cannot read private resources', async ({ browser, request: api }) => {
  const ownerContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL })
  const owner = await ownerContext.newPage()
  await signIn(ownerContext, owner, 'owner')
  const before = await database.pool.query('select steam_api_key from integration_credentials where user_id=$1', [fixture.actors.owner.id])
  originalSteamKey = before.rows[0]?.steam_api_key ?? null
  await owner.goto('/settings')
  await expect(owner.getByLabel('Steam API Key')).toHaveValue('')
  const secret = `synthetic-e2e-${randomUUID()}`
  await owner.getByLabel('Steam API Key').fill(secret)
  await owner.getByRole('button', { name: 'Update', exact: true }).first().click()
  await expect(owner.getByRole('status')).toContainText('Settings saved')
  await expect(owner.getByLabel('Steam API Key')).toHaveValue('')
  const settings = await request(owner, '/api/settings')
  expect(settings.status).toBe(200)
  expect(settings.body.hasSteamApiKey).toBe(true)
  expect(settings.body.steamApiKey).toBeUndefined()
  const stored = await database.pool.query('select steam_api_key from integration_credentials where user_id=$1', [fixture.actors.owner.id])
  expect(stored.rows[0].steam_api_key).not.toContain(secret)
  expect(decryptCredential(stored.rows[0].steam_api_key, fixture.actors.owner.id, 'steamApiKey', JSON.parse(process.env.CREDENTIAL_KEYS!))).toBe(secret)
  const point = `Synthetic location ${fixture.run}`
  const payload = { apiKey: process.env.LOCATION_API_KEY, userId: fixture.actors.owner.id, url: 'https://maps.apple.com', latitude: '0', longitude: '0', altitude: '0', full: point }
  expect((await api.post('/api/location', { data: { ...payload, apiKey: 'invalid' } })).status()).toBe(401)
  const ingress = await api.post('/api/location', { data: payload })
  expect(ingress.status()).toBe(200)
  expect((await ingress.json()).data.insertedDate).toMatch(/^\d{4}-/)
  const rows = await database.pool.query('select id, latitude, longitude, altitude from locations where display_name=$1 and user_id=$2', [point, fixture.actors.owner.id])
  expect(rows.rows).toHaveLength(1)
  runtimeLocations.push(rows.rows[0].id)
  expect(rows.rows[0]).toMatchObject({ latitude: 0, longitude: 0, altitude: 0 })
  expect((await request(owner, '/api/location/history?target=owner')).body.some((r: any) => r._id === rows.rows[0].id)).toBe(true)
  const viewerContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL })
  const viewer = await viewerContext.newPage()
  await signIn(viewerContext, viewer, 'viewer')
  expect((await request(viewer, '/api/location/history?target=owner')).status).toBe(403)
  expect((await request(viewer, '/api/sync/owner-locations?offset=-1')).status).toBe(403)
  expect((await request(viewer, '/api/notes')).body.some((r: any) => r.title === 'Imported owner-only E2E note')).toBe(false)
  expect((await request(viewer, '/api/notes', 'POST', { title: 'Denied', content: 'Denied', accessLevel: 'viewer' })).status).toBe(403)
  expect((await request(viewer, '/api/jobs', 'POST', { kind: 'steam' })).status).toBe(403)
  await ownerContext.close()
  await viewerContext.close()
})

test('role downgrade rejects old handles, removes privileged UI, and sign-out clears private state', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL })
  const page = await context.newPage()
  await signIn(context, page, 'editor')
  await page.goto('/editor')
  await expect(page.getByLabel('Title')).toBeVisible()
  const feed = await request(page, '/api/sync/notes?offset=-1')
  expect(feed.status).toBe(200)
  const ownerContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL })
  const owner = await ownerContext.newPage()
  await signIn(ownerContext, owner, 'owner')
  expect((await request(owner, `/api/admin/users/${fixture.actors.editor.id}/permission`, 'PATCH', { role: 'viewer' })).status).toBe(200)
  const handle = encodeURIComponent(feed.headers['electric-handle'])
  const offset = encodeURIComponent(feed.headers['electric-offset'])
  expect((await request(page, `/api/sync/notes?handle=${handle}&offset=${offset}`)).status).toBe(403)
  await expect(page.getByLabel('Title')).toHaveCount(0)
  await page.evaluate(async () => { await (window as any).Clerk.signOut() })
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible()
  expect((await request(page, '/api/notes')).status).toBe(401)
  await ownerContext.close()
  await context.close()
})

test('Railway cron worker recovers a persisted interrupted job and finishes its bounded retry path', async ({ browser }) => {
  test.setTimeout(420000)
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL })
  const page = await context.newPage()
  await signIn(context, page, 'owner')
  // Spotify has no credentials in this synthetic fixture: verify the real worker's
  // safe failure path without contacting third-party providers or injecting mocks.
  const created = await request(page, '/api/jobs', 'POST', { kind: 'spotify' })
  expect(created.status).toBe(202)
  const id = created.body._id
  const guard = await database.pool.query('select user_id from jobs where id=$1', [id])
  expect(guard.rows[0].user_id).toBe(fixture.actors.owner.id)
  runtimeJobs.push(id)
  await database.pool.query("update jobs set state='running', attempts=2, available_at=now() where id=$1", [id])
  await expect.poll(async () => {
    const row = await database.pool.query('select state, attempts from jobs where id=$1', [id])
    return row.rows[0]
  }, { timeout: 360000, intervals: [5000] }).toEqual({ state: 'failed', attempts: 3 })
  const result = await request(page, '/api/jobs')
  expect(result.status).toBe(200)
  expect(result.body.find((job: any) => job._id === id)).toMatchObject({ state: 'failed', attempts: 3, error: 'Spotify connection is not configured' })
  await context.close()
})

test('Electric preserves its persisted shape across a Railway restart and delivers subsequent writes', async ({ request: api }) => {
  test.setTimeout(180000)
  const project = process.env.E2E_RAILWAY_PROJECT_ID
  const environment = process.env.E2E_RAILWAY_ENVIRONMENT_ID
  if (project !== '1a7f0959-e76d-46a2-af3f-c1c13ad8f94e' || environment !== '1177f109-341a-4186-ad9e-7c0cf86f9742')
    throw new Error('Restart test is restricted to the isolated Railway preview')
  const snapshot = await api.get('/api/sync/public-steam?offset=-1')
  expect(snapshot.status()).toBe(200)
  const headers = snapshot.headers()
  const upstreamHandle = (handle: string) => JSON.parse(Buffer.from(handle.split('.')[0], 'base64url').toString()).h
  const originalHandle = upstreamHandle(headers['electric-handle'])
  const restartAt = new Date().toISOString()
  const railwayEnv = { ...process.env, RAILWAY_CALLER: 'skill:use-railway@1.6.1', RAILWAY_AGENT_SESSION: 'bueno-deployed-e2e' }
  try {
    await promisify(execFile)('railway', ['restart', '--project', project, '--environment', environment, '--service', 'electric', '--yes', '--json'], {
      timeout: 10000, env: railwayEnv,
    })
  } catch (error) {
    // Some CLI versions keep watching after submitting the restart. A timed-out
    // watcher is not a verdict: prove a new startup, without resubmitting it.
    if (!(error as { killed?: boolean }).killed) throw new Error('Railway restart submission failed')
  }
  await expect.poll(async () => {
    try {
      const logs = await promisify(execFile)('railway', ['logs', '--project', project, '--environment', environment, '--service', 'electric', '--since', restartAt, '--filter', 'Running Electric.Plug.Router', '--lines', '5', '--json'], {
        timeout: 20000, env: railwayEnv,
      })
      return logs.stdout.includes('Running Electric.Plug.Router')
    } catch { return false }
  }, { timeout: 90000, intervals: [2000] }).toBe(true)
  await expect.poll(async () => {
    try {
      const response = await api.get('/api/sync/public-steam?offset=-1', { timeout: 15000 })
      return response.status() === 200 ? upstreamHandle(response.headers()['electric-handle']) : null
    } catch { return null }
  }, { timeout: 90000, intervals: [2000] }).toBe(originalHandle)
  const stored = await database.pool.query('select last_updated from steam_data where user_id=$1', [fixture.actors.owner.id])
  expect(stored.rows).toHaveLength(1)
  const updated = new Date()
  try {
    await database.pool.query('update steam_data set last_updated=$1 where user_id=$2', [updated, fixture.actors.owner.id])
    const query = new URLSearchParams({ offset: headers['electric-offset'], handle: headers['electric-handle'], live: 'true' })
    await expect.poll(async () => {
      const response = await api.get(`/api/sync/public-steam?${query}`, { timeout: 15000 })
      if (response.status() !== 200) return false
      return (await response.json()).some((message: any) =>
        message.value?.user_id === fixture.actors.owner.id &&
        new Date(message.value.last_updated).getTime() === updated.getTime())
    }, { timeout: 30000, intervals: [500] }).toBe(true)
  } finally {
    await database.pool.query('update steam_data set last_updated=$1 where user_id=$2', [stored.rows[0].last_updated, fixture.actors.owner.id])
  }
})

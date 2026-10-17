import { test, expect, type BrowserContext } from '@playwright/test'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { createApp } from '../../server/app'
import { testConfig } from '../fixtures'
import * as schema from '../../server/db/schema'

test.skip(!process.env.TEST_NEON_DATABASE_URL || !process.env.TEST_NEON_REALTIME_URL || !process.env.TEST_NEON_REALTIME_SECRET, 'Explicit isolated Neon test configuration is required')
const origin = 'http://localhost:5173'
let pool: Pool, db: ReturnType<typeof drizzle<typeof schema>>, app: ReturnType<typeof createApp>, bundle: string
let owner: typeof schema.users.$inferSelect, editor: typeof schema.users.$inferSelect
const contexts: BrowserContext[] = []
test.beforeAll(async () => {
  if (new URL(process.env.TEST_NEON_DATABASE_URL!).hostname !== 'ep-late-star-b7836dbb.c-13.us-east-1.aws.neon.tech') throw new Error('Use only the isolated synthetic test branch')
  pool = new Pool({ connectionString: process.env.TEST_NEON_DATABASE_URL, connectionTimeoutMillis: 10000 })
  db = drizzle(pool, { schema })
  const prefix = `user_browser_${randomUUID().replaceAll('-', '')}`
  ;[owner, editor] = await db.insert(schema.users).values([{ clerkUserId: `${prefix}_owner`, role: 'owner' }, { clerkUserId: `${prefix}_editor`, role: 'editor' }]).returning()
  const subjects = new Set([owner.clerkUserId, editor.clerkUserId])
  app = createApp({ db, config: { ...testConfig, origins: [origin], ownerClerkId: owner.clerkUserId, realtimeProvider: 'neon', neonRealtimeUrl: process.env.TEST_NEON_REALTIME_URL, neonRealtimeSecret: process.env.TEST_NEON_REALTIME_SECRET, neonRealtimeDatabase: 'neondb' },
    authenticate: async req => {
      const subject = req.headers.get('authorization')?.replace('Bearer ', '')
      return subject && subjects.has(subject) ? { subject, sessionId: subject } : null
    }, verifySession: async subject => subjects.has(subject),
  })
  const result = await build({ entryPoints: ['tests/e2e/entry.tsx'], bundle: true, format: 'iife', write: false, platform: 'browser', alias: { '@clerk/react': resolve('tests/e2e/clerk.tsx') },
    define: { 'import.meta.env.VITE_API_URL': '""', 'import.meta.env.VITE_REALTIME_PROVIDER': '"neon"' }, loader: { '.css': 'empty' },
  })
  bundle = result.outputFiles[0].text
})
test.afterAll(async () => {
  for (const context of contexts) await context.close()
  if (owner && editor) {
    const ids = [owner.id, editor.id]
    await db.delete(schema.notes).where(inArray(schema.notes.userId, ids))
    await db.delete(schema.users).where(inArray(schema.users.id, ids))
  }
  await pool?.end()
})
async function attach(context: BrowserContext) {
  contexts.push(context)
  await context.addInitScript(subject => localStorage.setItem('test-subject', subject), editor.clerkUserId)
  await context.route(`${origin}/**`, async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.pathname.startsWith('/api/')) {
      const response = await app.fetch(new Request(request.url(), { method: request.method(), headers: request.headers(), body: ['GET', 'HEAD'].includes(request.method()) ? undefined : request.postData() }))
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
    }
    if (url.pathname === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>' })
  })
}

test('real Neon updates two tabs without REST refetch or Electric, then revokes private content and clears sign-out state', async ({ context, page }) => {
  await attach(context)
  const other = await context.newPage()
  let electricRequests = 0, noteReads = 0, noteCapabilities = 0
  context.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path.startsWith('/api/sync/')) electricRequests++
    if (path === '/api/notes' && req.method() === 'GET') noteReads++
    if (path === '/api/live/notes') noteCapabilities++
  })
  await page.goto(`${origin}/editor`); await other.goto(`${origin}/editor`)
  await expect(page.getByLabel('Title')).toBeVisible()
  await expect(other.getByLabel('Title')).toBeVisible()
  await expect.poll(() => noteCapabilities).toBe(2)
  // A direct SQL insert has no mutation callback that could invalidate queries.
  const [note] = await db.insert(schema.notes).values({ userId: owner.id, title: `External shared ${randomUUID()}`, content: 'Live editor-only content', accessLevel: 'editor' }).returning()
  await expect(page.getByRole('heading', { name: note.title })).toBeVisible()
  await expect(other.getByRole('heading', { name: note.title })).toBeVisible()
  const reads = noteReads
  await db.update(schema.notes).set({ title: 'Changed through Neon', updatedAt: new Date() }).where(eq(schema.notes.id, note.id))
  await expect(page.getByRole('heading', { name: 'Changed through Neon' })).toBeVisible()
  await expect(other.getByRole('heading', { name: 'Changed through Neon' })).toBeVisible()
  expect(noteReads).toBe(reads)
  expect(electricRequests).toBe(0)
  await db.update(schema.users).set({ role: 'viewer' }).where(eq(schema.users.id, editor.id))
  await expect(page.getByLabel('Title')).toHaveCount(0)
  await expect(other.getByText('Live editor-only content', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Test sign out' }).click()
  await expect(page.getByText('Live editor-only content', { exact: true })).toHaveCount(0)
})

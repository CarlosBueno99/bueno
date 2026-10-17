import { test, expect, type BrowserContext } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { fixture } from '../fixtures'
import { canonicalHash } from '../../scripts/migration/transform'
import { notes, users } from '../../server/db/schema'
import { eq } from 'drizzle-orm'
let f: Awaited<ReturnType<typeof fixture>>, bundle: string
const state = new Map<string, { hash: string; offset: number }>()
test.beforeAll(async () => {
  const result = await build({
    entryPoints: ['tests/e2e/entry.tsx'],
    bundle: true,
    format: 'iife',
    write: false,
    platform: 'browser',
    alias: { '@clerk/react': resolve('tests/e2e/clerk.tsx') },
    define: { 'import.meta.env.VITE_API_URL': '""', 'import.meta.env.VITE_REALTIME_PROVIDER': '"electric"' },
    loader: { '.css': 'empty' },
  })
  bundle = result.outputFiles![0].text
})
test.beforeEach(async () => {
  state.clear()
  f = await fixture(
    (async (input) => {
      const url = new URL(String(input)),
        table = url.searchParams.get('table')!,
        columns = url.searchParams.get('columns')!,
        params = [...url.searchParams]
          .filter(([key]) => /^params\[\d+\]$/.test(key))
          .sort(
            ([a], [b]) =>
              Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]),
          )
          .map(([, value]) => value),
        where = url.searchParams.get('where')!,
        handle = `shape-${canonicalHash({ table, columns, params, where }).slice(0, 12)}`
      if (url.searchParams.get('live') === 'true')
        await new Promise((r) => setTimeout(r, 150))
      const rows = await f.pg.query(
          `select ${columns} from ${table} where ${where}`,
          params,
        ),
        hash = canonicalHash(rows.rows),
        old = state.get(handle),
        changed = old?.hash !== hash,
        offset = (old?.offset ?? 0) + (changed ? 1 : 0)
      state.set(handle, { hash, offset })
      const shouldNotify = url.searchParams.get('offset') !== `${offset}_0`
      const schema = Object.fromEntries(
        columns
          .split(',')
          .map((column) => [
            column,
            { type: column === 'id' || column === 'user_id' ? 'uuid' : 'text' },
          ]),
      )
      return new Response(
        JSON.stringify([
          ...(shouldNotify
            ? [
                {
                  key: 'notification',
                  value: rows.rows[0] ?? {},
                  headers: { operation: 'insert' },
                },
              ]
            : []),
          { headers: { control: 'up-to-date' } },
        ]),
        {
          headers: {
            'content-type': 'application/json',
            'electric-handle': handle,
            'electric-offset': `${offset}_0`,
            'electric-schema': JSON.stringify(schema),
            'electric-up-to-date': 'true',
            'electric-cursor': String(offset),
          },
        },
      )
    }) as typeof fetch,
    { origins: ['https://bueno.test'] },
  )
})
test.afterEach(async () => {
  await f.pg.close()
})
async function attach(context: BrowserContext, subject?: string) {
  if (subject)
    await context.addInitScript(
      (value) => localStorage.setItem('test-subject', value),
      subject,
    )
  await context.route('https://bueno.test/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url())
    if (url.pathname.startsWith('/api/')) {
      const response = await f.app.fetch(
        new Request(req.url(), {
          method: req.method(),
          headers: req.headers(),
          body: ['GET', 'HEAD'].includes(req.method())
            ? undefined
            : req.postData(),
        }),
      )
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      })
    } else if (url.pathname === '/bundle.js')
      await route.fulfill({ contentType: 'text/javascript', body: bundle })
    else
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
      })
  })
}
test('public dashboard renders without anonymous skipped-query loading', async ({
  context,
  page,
}) => {
  await attach(context)
  await page.goto('https://bueno.test/')
  await expect(page.getByText('Dashboard', { exact: true })).toBeVisible()
  await expect(page.getByText('No Steam data available')).toBeVisible()
  await expect(page.getByText('Loading data...')).toHaveCount(0)
})
test('optimistic notes converge across tabs and clear on sign-out/account switch', async ({
  context,
  page,
}) => {
  await attach(context, 'user_editor')
  const other = await context.newPage()
  await page.goto('https://bueno.test/editor')
  await other.goto('https://bueno.test/editor')
  await expect(page.getByLabel('Title')).toBeVisible()
  await page.getByLabel('Title').fill('Two-tab note')
  await page.getByLabel('Content').fill('Synthetic content')
  await page.getByRole('button', { name: 'Create Note', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Two-tab note' }),
  ).toBeVisible()
  await expect(
    other.getByRole('heading', { name: 'Two-tab note' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(
    other.getByRole('heading', { name: 'Two-tab note' }),
  ).toHaveCount(0)
  await f.db.insert(notes).values({
    userId: f.editor.id,
    title: 'Private editor content',
    content: 'private',
    accessLevel: 'editor',
  })
  await expect(
    page.getByRole('heading', { name: 'Private editor content' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Test switch to viewer' }).click()
  await expect(page.getByText('private', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Test sign out' }).click()
  await expect(
    page.getByText('Private editor content', { exact: true }),
  ).toHaveCount(0)
})
test('settings secrets remain blank and permission changes clear restricted UI', async ({
  context,
  page,
}) => {
  await attach(context, 'user_owner')
  await page.goto('https://bueno.test/settings')
  await expect(page.getByLabel('Steam API Key')).toHaveValue('')
  await page.getByLabel('Steam API Key').fill('synthetic-test-key')
  await page
    .getByRole('button', { name: 'Update', exact: true })
    .first()
    .click()
  await expect(page.getByLabel('Steam API Key')).toHaveValue('')
  await expect(page.getByRole('status')).toContainText('Settings saved')
  await f.db
    .update(users)
    .set({ role: 'viewer' })
    .where(eq(users.id, f.owner.id))
  await expect(page.getByText('API Key Management')).toHaveCount(0)
})
test('shows optimistic feedback before commit and restores feedback on denied writes', async ({
  context,
  page,
}) => {
  await attach(context, 'user_editor')
  await page.goto('https://bueno.test/editor')
  await expect(page.getByLabel('Title')).toBeVisible()
  let release!: () => void
  const blocked = new Promise<void>((r) => (release = r))
  await page.route('https://bueno.test/api/notes', async (route) => {
    if (route.request().method() === 'POST') await blocked
    await route.fallback()
  })
  await page.getByLabel('Title').fill('Optimistic pending')
  await page.getByLabel('Content').fill('content')
  await page.getByRole('button', { name: 'Create Note', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Optimistic pending' }),
  ).toBeVisible()
  expect(await f.db.select().from(notes)).toHaveLength(0)
  release()
  await expect(page.getByLabel('Title')).toHaveValue('')
  await page.getByLabel('Title').fill('Denied owner note')
  await page.getByLabel('Content').fill('content')
  await page.getByLabel('Minimum access level').selectOption('owner')
  await page.getByRole('button', { name: 'Create Note', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Note access level not allowed',
  )
  await expect(
    page.getByRole('heading', { name: 'Denied owner note' }),
  ).toHaveCount(0)
  expect(await f.db.select().from(notes)).toHaveLength(1)
})

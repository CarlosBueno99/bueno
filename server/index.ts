import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { readFileSync } from 'node:fs'
import { getApp } from './runtime'
const app = getApp()
app.use('/assets/*', serveStatic({ root: './dist/static' }))
app.use('*', serveStatic({ root: './dist/static' }))
let index: string | undefined
try {
  index = readFileSync('dist/static/index.html', 'utf8')
} catch {}
if (index)
  app.get('*', (c) =>
    c.req.path.startsWith('/api/') ? c.notFound() : c.html(index!),
  )
const server = serve(
  { fetch: app.fetch, port: Number(process.env.PORT) || 3000 },
  () => console.log(JSON.stringify({ event: 'api_started' })),
)
process.on('SIGTERM', () => server.close(() => process.exit(0)))
process.on('SIGINT', () => server.close(() => process.exit(0)))

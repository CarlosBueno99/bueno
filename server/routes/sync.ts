import { createHmac, timingSafeEqual } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'
import { eq } from 'drizzle-orm'
import { users } from '../db/schema'
import type { App, Dependencies } from '../app'
import { ownerUser } from '../services/users'
import { defineShape } from '../sync/shapes'
export const MAX_SYNC_BYTES = 4 * 1024 * 1024
export const SYNC_TIMEOUT_MS = 8000
export function signHandle(handle: string, scope: string, secret: string) {
  if (!secret)
    throw new HTTPException(503, { message: 'Sync signing is not configured' })
  const body = Buffer.from(
    JSON.stringify({ h: handle, s: scope, e: Date.now() + 900000 }),
  ).toString('base64url')
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
}
export function verifyHandle(token: string, scope: string, secret: string) {
  try {
    const [body, mac, extra] = token.split('.'),
      expected = createHmac('sha256', secret).update(body).digest(),
      actual = Buffer.from(mac, 'base64url')
    if (
      extra ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      throw new Error()
    const value = JSON.parse(Buffer.from(body, 'base64url').toString())
    if (
      value.s !== scope ||
      value.e < Date.now() ||
      typeof value.h !== 'string' ||
      value.h.length > 200
    )
      throw new Error()
    return value.h as string
  } catch {
    throw new HTTPException(403, {
      message: 'Feed handle invalid for this session',
    })
  }
}
export function validateProtocol(query: URLSearchParams) {
  const allowed = new Set([
    'offset',
    'handle',
    'live',
    'cursor',
    'log',
    'expired_handle',
    'cache-buster',
  ])
  for (const key of query.keys())
    if (!allowed.has(key) || query.getAll(key).length !== 1)
      throw new HTTPException(422, { message: 'Unsupported sync parameter' })
  const offset = query.get('offset') ?? '-1'
  if (offset.length > 128 || !/^(?:-1|\d+_(?:\d+|inf))$/.test(offset))
    throw new HTTPException(422, { message: 'Invalid sync offset' })
  if (query.has('log') && query.get('log') !== 'full')
    throw new HTTPException(422, { message: 'Only full log mode is supported' })
  if (
    (query.get('expired_handle')?.length ?? 0) > 3000 ||
    (query.get('cache-buster')?.length ?? 0) > 200
  )
    throw new HTTPException(422, { message: 'Sync parameter too long' })
  if (query.has('live') && !['true', 'false'].includes(query.get('live')!))
    throw new HTTPException(422, { message: 'Invalid live option' })
  if (
    (query.get('handle')?.length ?? 0) > 3000 ||
    (query.get('cursor')?.length ?? 0) > 200
  )
    throw new HTTPException(422, { message: 'Sync parameter too long' })
}
async function boundedBody(response: Response) {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > MAX_SYNC_BYTES)
        throw new HTTPException(502, { message: 'Sync response exceeds limit' })
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel()
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  return body
}
export function registerSyncRoutes(app: App, deps: Dependencies) {
  app.get('/api/sync/:name', async (c) => {
    const { db, config } = deps
    if (!config.electricSecret || !config.syncSigningSecret)
      throw new HTTPException(503, {
        message: 'Realtime service is not configured',
      })
    const query = new URL(c.req.url).searchParams
    validateProtocol(query)
    const actor = c.get('user'),
      owner = await ownerUser(db, config.ownerClerkId),
      shape = defineShape(c.req.param('name'), actor, owner?.id ?? null)
    const upstream = new URL('/v1/shape', config.electricUrl)
    for (const [key, value] of Object.entries({
      table: shape.table,
      columns: shape.columns,
      where: shape.where,
      secret: config.electricSecret,
      offset: query.get('offset') ?? '-1',
    }))
      upstream.searchParams.set(key, value)
    for (const [index, value] of Object.entries(shape.params))
      upstream.searchParams.set(`params[${index}]`, value)
    upstream.searchParams.set('log', 'full')
    if (query.has('expired_handle'))
      upstream.searchParams.set(
        'expired_handle',
        verifyHandle(
          query.get('expired_handle')!,
          shape.scope,
          config.syncSigningSecret,
        ),
      )
    for (const key of ['live', 'cursor'])
      if (query.has(key)) upstream.searchParams.set(key, query.get(key)!)
    if (query.has('handle'))
      upstream.searchParams.set(
        'handle',
        verifyHandle(
          query.get('handle')!,
          shape.scope,
          config.syncSigningSecret,
        ),
      )
    if (
      query.get('offset') !== '-1' &&
      query.has('offset') &&
      !query.has('handle')
    )
      throw new HTTPException(422, { message: 'Continuation handle required' })
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS)
    const abort = () => controller.abort()
    c.req.raw.signal.addEventListener('abort', abort, { once: true })
    // The session was verified when the poll started; a short-lived token
    // expiring during the wait is not a revocation. Role changes are.
    const authorizeAfterPoll = async () => {
      if (actor && !c.req.param('name').startsWith('public-')) {
        const [fresh] = await db
          .select({ role: users.role })
          .from(users)
          .where(eq(users.id, actor.id))
        if (!fresh || fresh.role !== actor.role)
          throw new HTTPException(403, {
            message: 'Authorization changed; reconnect',
          })
      }
    }
    try {
      const response = await (deps.fetcher ?? fetch)(upstream, {
        signal: controller.signal,
        redirect: 'error',
      })
      if (!response.ok && response.status !== 409) {
        await response.body?.cancel()
        throw new HTTPException(
          response.status === 401 || response.status === 403 ? 503 : 502,
          { message: 'Realtime upstream unavailable' },
        )
      }
      const body = await boundedBody(response)
      // Current policy is checked again after the bounded wait, before bytes leave Hono.
      await authorizeAfterPoll()
      const headers = new Headers({
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store',
        Vary: 'Authorization, Cookie, Origin',
      })
      for (const [key, value] of response.headers)
        if (key.startsWith('electric-') || key === 'retry-after')
          headers.set(key, value)
      const handle = response.headers.get('electric-handle')
      if (handle)
        headers.set(
          'electric-handle',
          signHandle(handle, shape.scope, config.syncSigningSecret),
        )
      // Electric 409 bodies contain continuation handles: sign those too.
      let output: Uint8Array = body
      if (response.status === 409) {
        const messages = JSON.parse(new TextDecoder().decode(body))
        for (const message of messages)
          if (message.headers?.handle)
            message.headers.handle = signHandle(
              message.headers.handle,
              shape.scope,
              config.syncSigningSecret,
            )
        output = new TextEncoder().encode(JSON.stringify(messages))
      }
      return new Response(
        response.status === 204 ? null : (output as BodyInit),
        {
          status: response.status,
          headers,
        },
      )
    } catch (error) {
      if (controller.signal.aborted && !c.req.raw.signal.aborted) {
        // A bounded live timeout keeps the same authorized offset and handle.
        if (query.get('live') === 'true' && query.has('handle')) {
          await authorizeAfterPoll()
          const renewed = signHandle(
            verifyHandle(
              query.get('handle')!,
              shape.scope,
              config.syncSigningSecret,
            ),
            shape.scope,
            config.syncSigningSecret,
          )
          return new Response(null, {
            status: 204,
            headers: {
              'content-type': 'application/json',
              'cache-control': 'private, no-store',
              Vary: 'Authorization, Cookie, Origin',
              'electric-offset': query.get('offset')!,
              'electric-handle': renewed,
              'electric-cursor': query.get('cursor') ?? '',
              'electric-up-to-date': 'true',
            },
          })
        }
        throw new HTTPException(504, { message: 'Realtime request timed out' })
      }
      if (error instanceof HTTPException) throw error
      throw new HTTPException(502, { message: 'Realtime upstream unavailable' })
    } finally {
      clearTimeout(timer)
      c.req.raw.signal.removeEventListener('abort', abort)
    }
  })
}

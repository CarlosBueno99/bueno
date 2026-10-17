// Read-only Neon Realtime soak and cold-start gate for a deployed preview.
// It subscribes to the public dashboard capability exactly as an anonymous
// browser does, never writes, and never records capabilities. Periodically it
// disconnects and idles so compute can suspend, then measures time to first
// live snapshot. Exits non-zero when an outage, cold start, or refresh failure
// exceeds the configured gate.
import { appendFile } from 'node:fs/promises'
import {
  createRealtimeClient,
  QueryRefreshController,
  type SealedLiveQuery,
} from '@neon/realtime/client'

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback
  if (value === undefined) throw new Error(`${name} is required`)
  return value
}
const api = new URL(env('SOAK_API_URL')).origin
const output = env('SOAK_OUTPUT')
const hours = Number(env('SOAK_HOURS', '48'))
const segmentHours = Number(env('SOAK_SEGMENT_HOURS', '6'))
const idleMinutes = Number(env('SOAK_IDLE_MINUTES', '10'))
const maxColdStartMs = Number(env('SOAK_MAX_COLD_START_MS', '15000'))
const maxOutageMs = Number(env('SOAK_MAX_OUTAGE_MS', '60000'))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const record = (event: Record<string, unknown>) =>
  appendFile(
    output,
    JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n',
    { mode: 0o600 },
  )

type Capability = { url: string; query: SealedLiveQuery<unknown> }
async function capability(): Promise<Capability> {
  const response = await fetch(`${api}/api/live/dashboard`)
  if (!response.ok) throw new Error(`Capability request failed: ${response.status}`)
  return response.json()
}

/** Stays subscribed until `until`, reconnecting like the browser after errors. */
async function segment(until: number) {
  const stats = { firstLiveMs: -1, outages: [] as number[], renewals: 0, exhausted: 0, reconnects: 0 }
  const started = Date.now()
  // Outages run from losing the live state to regaining it, across reconnects.
  let downSince: number | undefined
  const changed = (live: boolean) => {
    if (live && stats.firstLiveMs < 0) stats.firstLiveMs = Date.now() - started
    else if (live && downSince !== undefined) stats.outages.push(Date.now() - downSince)
    if (live) downSince = undefined
    else if (stats.firstLiveMs >= 0) downSince ??= Date.now()
  }
  while (Date.now() < until) {
    const attempt = await new Promise<'expired' | 'failed'>((resolve) => {
      let client: ReturnType<typeof createRealtimeClient> | undefined
      let refresh: QueryRefreshController<unknown> | undefined
      let done = false
      const finish = (reason: 'expired' | 'failed') => {
        if (done) return
        done = true
        clearTimeout(timer)
        refresh?.stop()
        client?.close()
        if (reason === 'failed') changed(false)
        resolve(reason)
      }
      const timer = setTimeout(() => finish('expired'), until - Date.now())
      capability().then(({ url, query }) => {
        if (done) return
        client = createRealtimeClient({ url, logLevel: 'silent' })
        const subscription = client.subscribe(query)
        subscription.onChange((snapshot) => {
          if (done) return
          changed(snapshot.status === 'live')
          if (snapshot.status === 'error') finish('failed')
        })
        refresh = new QueryRefreshController({
          query,
          subscription,
          refreshQuery: async () => (await capability()).query,
          renewSubscription: (next) => subscription.renew(next),
          onSubscriptionRenewed: () => stats.renewals++,
          onRefreshExhausted: () => {
            stats.exhausted++
            finish('failed')
          },
        })
        refresh.start()
      }, () => finish('failed'))
    })
    if (attempt === 'failed') {
      stats.reconnects++
      await sleep(Math.min(5000, Math.max(0, until - Date.now())))
    }
  }
  // An outage still open when the segment ends never recovered.
  if (downSince !== undefined) stats.outages.push(Date.now() - downSince)
  return stats
}

async function main() {
  const end = Date.now() + hours * 3600000
  const coldStarts: number[] = [], outages: number[] = []
  let exhausted = 0
  await record({ event: 'soak_started', api, hours, segmentHours, idleMinutes })
  while (Date.now() < end) {
    const stats = await segment(Math.min(end, Date.now() + segmentHours * 3600000))
    coldStarts.push(stats.firstLiveMs)
    outages.push(...stats.outages)
    exhausted += stats.exhausted
    await record({ event: 'segment_finished', ...stats, outages: stats.outages.length, longestOutageMs: Math.max(0, ...stats.outages) })
    if (Date.now() + idleMinutes * 60000 >= end) break
    // Disconnect fully so the branch can suspend before the next cold start.
    await sleep(idleMinutes * 60000)
  }
  const summary = {
    event: 'soak_finished',
    coldStartsMs: coldStarts,
    maxColdStartMs: Math.max(...coldStarts),
    outages: outages.length,
    longestOutageMs: Math.max(0, ...outages),
    exhausted,
  }
  const passed =
    coldStarts.every((ms) => ms >= 0 && ms <= maxColdStartMs) &&
    summary.longestOutageMs <= maxOutageMs &&
    exhausted === 0
  await record({ ...summary, passed })
  console.log(JSON.stringify({ ...summary, passed }))
  // Closed SDK clients can leave handles open; the gate result is final here.
  process.exit(passed ? 0 : 1)
}

main().catch(async (error) => {
  await record({ event: 'soak_failed', message: error instanceof Error ? error.message : 'Error' }).catch(() => {})
  console.error(JSON.stringify({ event: 'soak_failed' }))
  process.exit(1)
})

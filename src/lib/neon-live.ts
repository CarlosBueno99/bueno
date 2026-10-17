import { createRealtimeClient, QueryRefreshController, type RealtimeClient, type SealedLiveQuery, type MaterializedLiveQuerySubscription } from '@neon/realtime/client'
import { ApiError } from './api'
import { liveResult } from '../../shared/live-results'

type Row = Record<string, unknown>
type Capability = { url: string; query: SealedLiveQuery<Row> }
type Listener = { data: (value: unknown) => void; state: (live: boolean) => void }
type Entry = { listeners: Set<Listener>; stop?: () => void; value?: unknown; live: boolean }

/** One socket per session, one subscription per resource, no persisted tokens. */
export class NeonLiveRegistry {
  private client?: RealtimeClient
  private url?: string
  private entries = new Map<string, Entry>()
  private retry?: ReturnType<typeof setTimeout>
  private closed = false
  private paused = false
  private epoch = 0
  constructor(
    private request: (path: string, signal: AbortSignal) => Promise<Capability>,
    private denied: () => void,
  ) {}
  watch(resource: string, data: (value: unknown) => void, state: (live: boolean) => void) {
    // React StrictMode replays effects on the same registry instance. A fresh
    // watch may reopen it; epoch/abort guards still discard old in-flight work.
    this.closed = false
    let entry = this.entries.get(resource)
    if (!entry) {
      entry = { listeners: new Set(), live: false }
      this.entries.set(resource, entry)
    }
    const listener = { data, state }
    entry.listeners.add(listener)
    state(entry.live)
    if (entry.live) data(entry.value)
    if (!entry.stop && !this.retry && !this.paused) void this.start(resource, entry)
    return () => {
      entry!.listeners.delete(listener)
      if (!entry!.listeners.size) {
        entry!.stop?.()
        this.entries.delete(resource)
        if (!this.entries.size) { this.client?.close(); this.client = undefined; this.url = undefined }
      }
    }
  }
  private async start(resource: string, entry: Entry) {
    const controller = new AbortController(), epoch = this.epoch
    let subscription: MaterializedLiveQuerySubscription<Row> | undefined
    let refresh: QueryRefreshController<Row> | undefined
    const active = () => !this.closed && !this.paused && !controller.signal.aborted && epoch === this.epoch && this.entries.get(resource) === entry
    entry.stop = () => { controller.abort(); refresh?.stop(); subscription?.unsubscribe() }
    const fetchQuery = async () => {
      try { return await this.request(`/api/live/${resource}`, controller.signal) }
      catch (error) {
        if (active() && error instanceof ApiError && [401, 403].includes(error.status)) {
          this.close()
          this.denied()
        }
        throw error
      }
    }
    try {
      const capability = await fetchQuery()
      if (!active()) return
      if (this.url && this.url !== capability.url) throw new Error('Realtime endpoint changed')
      this.url = capability.url
      this.client ??= createRealtimeClient({ url: capability.url, logLevel: 'silent' })
      subscription = this.client.subscribe(capability.query)
      subscription.onChange(snapshot => {
        if (!active()) return
        entry.live = snapshot.status === 'live'
        for (const listener of entry.listeners) listener.state(entry.live)
        if (snapshot.status === 'error') { this.recover(); return }
        if (entry.live && snapshot.data) {
          entry.value = liveResult(resource, snapshot.data)
          for (const listener of entry.listeners) listener.data(entry.value)
        }
      })
      refresh = new QueryRefreshController({
        query: capability.query,
        subscription,
        refreshQuery: async () => {
          const next = await fetchQuery()
          if (next.url !== this.url) throw new Error('Realtime endpoint changed')
          return next.query
        },
        renewSubscription: query => subscription!.renew(query),
        onRefreshExhausted: () => { if (active()) this.recover() },
      })
      refresh.start()
    } catch {
      if (active()) this.recover()
    }
  }
  private recover() {
    if (this.closed || this.paused || this.retry) return
    this.epoch++
    for (const entry of this.entries.values()) {
      entry.stop?.(); entry.stop = undefined; entry.live = false
      for (const listener of entry.listeners) listener.state(false)
    }
    this.client?.close(); this.client = undefined; this.url = undefined
    this.retry = setTimeout(() => {
      this.retry = undefined
      for (const [resource, entry] of this.entries) void this.start(resource, entry)
    }, 5000)
  }
  setVisible(visible: boolean) {
    if (this.closed || this.paused === !visible) return
    this.paused = !visible
    if (this.paused) {
      this.epoch++
      clearTimeout(this.retry); this.retry = undefined
      for (const entry of this.entries.values()) {
        entry.stop?.(); entry.stop = undefined; entry.live = false
        for (const listener of entry.listeners) listener.state(false)
      }
      this.client?.close(); this.client = undefined; this.url = undefined
    } else {
      for (const [resource, entry] of this.entries) void this.start(resource, entry)
    }
  }
  close() {
    if (this.closed) return
    this.closed = true; this.epoch++
    clearTimeout(this.retry)
    for (const entry of this.entries.values()) entry.stop?.()
    this.entries.clear(); this.client?.close(); this.client = undefined
  }
}

import { ShapeStream } from '@electric-sql/client'
import { API_BASE } from './api'
export function subscribeToFeed(
  name: string,
  getToken: () => Promise<string | null>,
  changed: () => void,
  denied: () => void,
  failed: () => void,
) {
  const controller = new AbortController()
  const stream = new ShapeStream({
    url: new URL(
      `${API_BASE}/api/sync/${name}`,
      window.location.origin,
    ).toString(),
    signal: controller.signal,
    liveSse: false,
    headers: {
      Authorization: async () => {
        const token = await getToken()
        return token ? `Bearer ${token}` : ''
      },
    },
    fetchClient: async (input, init) => {
      const response = await fetch(input, { ...init, credentials: 'include' })
      // Stop this stream either way; listeners fall back to slow polling.
      // Only a 403 means access changed and private data must be dropped; a
      // 401 is a missing or expired token, which a reset would not fix.
      if (response.status === 401 || response.status === 403) {
        controller.abort()
        failed()
        if (response.status === 403) denied()
      }
      return response
    },
    onError: () => {
      failed()
      return {}
    },
    backoffOptions: { initialDelay: 1000, maxDelay: 10000, multiplier: 2 },
  })
  let initialized = false
  const unsubscribe = stream.subscribe((messages) => {
    const hasChanges = messages.some(
      (message) =>
        'key' in message || (message.headers as any).control === 'must-refetch',
    )
    const initialReady =
      !initialized &&
      messages.some(
        (message) => (message.headers as any).control === 'up-to-date',
      )
    if (initialReady) initialized = true
    if (hasChanges || initialReady) changed()
  })
  return () => {
    controller.abort()
    unsubscribe()
  }
}

// One stream per feed within a session; multiple components share notifications.
export class FeedRegistry {
  private polls = new Map<string, { count: number; stop: () => void }>()
  private feeds = new Map<
    string,
    {
      stop: () => void
      listeners: Set<{ changed: () => void; failed: () => void }>
    }
  >()
  constructor(
    private getToken: () => Promise<string | null>,
    private denied: () => void,
  ) {}
  watch(name: string, changed: () => void, failed: () => void) {
    let feed = this.feeds.get(name)
    if (!feed) {
      const listeners = new Set<{ changed: () => void; failed: () => void }>()
      feed = {
        listeners,
        stop: subscribeToFeed(
          name,
          this.getToken,
          () => listeners.forEach((l) => l.changed()),
          this.denied,
          () => listeners.forEach((l) => l.failed()),
        ),
      }
      this.feeds.set(name, feed)
    }
    const listener = { changed, failed }
    feed.listeners.add(listener)
    return () => {
      feed!.listeners.delete(listener)
      if (!feed!.listeners.size) {
        feed!.stop()
        this.feeds.delete(name)
      }
    }
  }
  watchPoll(key: string, refresh: () => Promise<unknown>) {
    let entry = this.polls.get(key)
    if (!entry) {
      const tick = () => {
        if (!document.hidden) void refresh()
      }
      const timer = setInterval(tick, 10000)
      document.addEventListener('visibilitychange', tick)
      entry = {
        count: 0,
        stop: () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', tick)
        },
      }
      this.polls.set(key, entry)
    }
    entry.count++
    return () => {
      entry!.count--
      if (!entry!.count) {
        entry!.stop()
        this.polls.delete(key)
      }
    }
  }
  close() {
    for (const poll of this.polls.values()) poll.stop()
    this.polls.clear()
    for (const feed of this.feeds.values()) feed.stop()
    this.feeds.clear()
  }
}

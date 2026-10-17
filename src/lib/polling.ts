// One visibility-aware timer per external-provider resource within a session.
export class PollRegistry {
  private polls = new Map<string, { count: number; stop: () => void }>()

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
  }
}

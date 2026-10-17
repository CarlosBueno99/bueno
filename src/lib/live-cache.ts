import type { QueryClient } from '@tanstack/react-query'

// Resources with optimistic writes, keyed to the mutation that owns their cache.
const optimisticWrites: Record<string, readonly unknown[]> = {
  notes: ['notes-write'],
}

/**
 * Writes live results into the query cache. A result that arrives while an
 * optimistic write is pending is deferred, not dropped: the latest one is
 * applied as soon as the last write settles. The query is disabled while live,
 * so invalidation alone would never catch up.
 */
export function liveCacheWriter(client: QueryClient, key: string) {
  const mutationKey = optimisticWrites[key]
  let deferred: { value: unknown } | undefined
  const writing = () =>
    !!mutationKey && client.isMutating({ mutationKey }) > 0
  const apply = (value: unknown) => {
    void client.cancelQueries({ queryKey: [key], exact: true })
    client.setQueryData([key], value)
  }
  const stop = mutationKey
    ? client.getMutationCache().subscribe(() => {
        if (!deferred || writing()) return
        const { value } = deferred
        deferred = undefined
        apply(value)
      })
    : () => {}
  return {
    write(value: unknown) {
      if (writing()) deferred = { value }
      else {
        deferred = undefined
        apply(value)
      }
    },
    stop,
  }
}

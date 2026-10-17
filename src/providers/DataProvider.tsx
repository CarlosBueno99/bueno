import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useAuth, useUser } from '@clerk/react'
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query'
import { FeedRegistry } from '../lib/sync'
import { NeonLiveRegistry } from '../lib/neon-live'
import { apiRequest } from '../lib/api'
import { useMe } from '../lib/data'
import type { Role } from '../../shared/contracts'
interface Session {
  subject: string | null
  isAuthenticated: boolean
  isLoaded: boolean
  getToken: () => Promise<string | null>
  request: <T>(
    path: string,
    init?: RequestInit,
    signal?: AbortSignal,
  ) => Promise<T>
  resetPrivate: () => void
  feeds: FeedRegistry
  live: NeonLiveRegistry
}
const Context = createContext<Session | null>(null)
export const useDataSession = () => {
  const value = useContext(Context)
  if (!value) throw new Error('DataProvider missing')
  return value
}
function ObserveRole({ onRole }: { onRole: (role: Role | null) => void }) {
  const user = useMe()
  useEffect(() => {
    if (user.data !== undefined) onRole(user.data?.role ?? null)
  }, [user.data?.role, onRole])
  return null
}
export function SessionProvider({
  subject,
  isLoaded = true,
  getToken,
  onRole,
  resetPrivate,
  children,
}: {
  subject: string | null
  isLoaded?: boolean
  getToken: () => Promise<string | null>
  onRole?: (role: Role | null) => void
  resetPrivate?: () => void
  children: ReactNode
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 10000, retry: 1, refetchOnWindowFocus: true },
          mutations: { retry: false },
        },
      }),
  )
  useEffect(
    () => () => {
      void client.cancelQueries()
      client.clear()
    },
    [client],
  )
  const reset = useMemo(
    () =>
      resetPrivate ??
      (() => {
        client.clear()
      }),
    [resetPrivate, client],
  )
  const feeds = useMemo(
    () =>
      new FeedRegistry(getToken, () => {
        void client.cancelQueries()
        client.clear()
        reset()
      }),
    [getToken, client, reset],
  )
  useEffect(() => () => feeds.close(), [feeds])
  const live = useMemo(() => new NeonLiveRegistry(
    async (path, signal) => apiRequest(path, await getToken(), undefined, signal),
    () => { void client.cancelQueries(); client.clear(); reset() },
  ), [getToken, client, reset])
  useEffect(() => {
    const visibility = () => live.setVisible(!document.hidden)
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => { document.removeEventListener('visibilitychange', visibility); live.close() }
  }, [live])
  const value = useMemo(
    () => ({
      subject,
      isLoaded,
      isAuthenticated: !!subject,
      getToken,
      request: async <T,>(
        path: string,
        init?: RequestInit,
        signal?: AbortSignal,
      ) => apiRequest<T>(path, await getToken(), init, signal),
      resetPrivate: reset,
      feeds,
      live,
    }),
    [subject, isLoaded, getToken, reset, feeds, live],
  )
  return (
    <Context.Provider value={value}>
      <QueryClientProvider client={client}>
        {onRole && <ObserveRole onRole={onRole} />}
        <div key={subject ?? 'anonymous'}>{children}</div>
      </QueryClientProvider>
    </Context.Provider>
  )
}
export default function DataProvider({ children }: { children: ReactNode }) {
  const { userId, isLoaded, getToken } = useAuth(),
    { user } = useUser()
  const [generation, setGeneration] = useState(0),
    lastRole = useRef<{ subject: string | null; role: Role | null } | null>(
      null,
    ),
    lastReset = useRef(0)
  // Resets are rate-limited so a denial that persists after remounting
  // degrades to polling instead of remounting the app in a loop.
  const resetPrivate = useMemo(
    () => () => {
      if (Date.now() - lastReset.current < 30000) return
      lastReset.current = Date.now()
      setGeneration((v) => v + 1)
    },
    [],
  )
  // The first role seen for a subject is not a change; only a later,
  // different role drops private data. Keeping the role out of the key avoids
  // remounting the whole app once /api/me first resolves.
  const onRole = useMemo(
    () => (next: Role | null) => {
      const subject = userId ?? null,
        previous = lastRole.current
      lastRole.current = { subject, role: next }
      // Never rate-limited: a role change must always drop private data.
      if (previous?.subject === subject && previous.role !== next)
        setGeneration((v) => v + 1)
    },
    [userId],
  )
  return (
    <SessionProvider
      key={`${userId ?? 'anonymous'}:${generation}`}
      subject={userId ?? null}
      isLoaded={isLoaded}
      getToken={getToken}
      onRole={onRole}
      resetPrivate={resetPrivate}
    >
      <EnsureProfile profile={user} />
      {children}
    </SessionProvider>
  )
}
function EnsureProfile({
  profile,
}: {
  profile: ReturnType<typeof useUser>['user']
}) {
  const { request, subject } = useDataSession(),
    client = useQueryClient()
  useEffect(() => {
    if (subject && profile)
      void request('/api/users/ensure', {
        method: 'POST',
        body: JSON.stringify({
          name: profile.fullName ?? profile.username ?? '',
          email: profile.primaryEmailAddress?.emailAddress,
          image: profile.imageUrl,
        }),
      })
        .then(() => client.invalidateQueries({ queryKey: ['me'] }))
        .catch(() => {})
  }, [subject, profile?.id, request])
  return null
}

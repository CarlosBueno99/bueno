import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDataSession } from '../providers/DataProvider'
import type {
  Dashboard,
  Job,
  Location,
  Match,
  Note,
  NowPlaying,
  Settings,
  User,
  Access,
  JobKind,
  Role,
  YoutubeAccount,
  YoutubeExistingPolicy,
  YoutubeSync,
  YoutubeSyncMode,
  YoutubeSyncStep,
} from '../../shared/contracts'
import { ApiError } from './api'
const neonLive = import.meta.env.VITE_REALTIME_PROVIDER === 'neon'
function useFeed(names: string[], key: string, enabled: boolean) {
  const client = useQueryClient(),
    session = useDataSession(),
    joined = names.join(','),
    [syncError, setSyncError] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const stops = joined
      .split(',')
      .filter(Boolean)
      .map((name) =>
        session.feeds.watch(
          name,
          () => {
            setSyncError(false)
            if (
              key !== 'notes' ||
              !client.isMutating({ mutationKey: ['notes-write'] })
            )
              void client.invalidateQueries(
                { queryKey: [key] },
                { cancelRefetch: false },
              )
          },
          () => setSyncError(true),
        ),
      )
    return () => stops.forEach((stop) => stop())
  }, [joined, key, enabled, client, session.feeds])
  return syncError
}
function useResource<T>(
  key: string,
  path: string,
  feeds: string[],
  enabled = true,
  publicRead = false,
) {
  const session = useDataSession(),
    active =
      enabled && session.isLoaded && (publicRead || session.isAuthenticated),
    syncError = useFeed(feeds, key, active && !neonLive),
    [live, setLive] = useState(false),
    client = useQueryClient()
  useEffect(() => {
    if (!neonLive || !active) return
    return session.live.watch(key, value => {
      if (key === 'notes' && client.isMutating({ mutationKey: ['notes-write'] })) return
      void client.cancelQueries({ queryKey: [key], exact: true })
      client.setQueryData([key], value)
    }, setLive)
  }, [key, active, client, session.live])
  const query = useQuery<T>({
    queryKey: [key],
    enabled: active && !(neonLive && live),
    queryFn: ({ signal }) => session.request<T>(path, undefined, signal),
    refetchInterval: syncError || (neonLive && !live) ? 15000 : false,
  })
  return { ...query, data: active ? query.data : undefined, syncError }
}
export function useMe() {
  const { isAuthenticated } = useDataSession()
  return useResource<User | null>(
    'me',
    '/api/me',
    isAuthenticated ? ['me'] : [],
    true,
    true,
  )
}
export function useDashboard() {
  const { isAuthenticated } = useDataSession()
  return useResource<Dashboard>(
    'dashboard',
    '/api/dashboard',
    [
      'public-steam',
      'public-spotify',
      ...(isAuthenticated ? ['steam', 'spotify'] : []),
    ],
    true,
    true,
  )
}
export function useSettings() {
  return useResource<Settings>('settings', '/api/settings', [
    'settings',
    'spotify',
  ])
}
export function useNotes() {
  return useResource<Note[]>('notes', '/api/notes', ['notes'])
}
export function useLocations(target: 'self' | 'owner', enabled = true) {
  return useResource<Location[]>(
    `locations-${target}`,
    `/api/location/history?target=${target}`,
    [target === 'owner' ? 'owner-locations' : 'locations'],
    enabled,
  )
}
export function useMatches() {
  return useResource<Match[]>('matches', '/api/cs/mine', ['matches'])
}
export function useJobs() {
  const me = useMe()
  return useResource<Job[]>(
    'jobs',
    '/api/jobs',
    ['jobs'],
    !!me.data && ['admin', 'owner'].includes(me.data.role),
  )
}
export function useAdminUsers() {
  const me = useMe()
  return useResource<User[]>(
    'admin-users',
    '/api/admin/users',
    [],
    !!me.data && ['admin', 'owner'].includes(me.data.role),
  )
}
export function useNowPlaying() {
  const session = useDataSession(),
    client = useQueryClient(),
    [visible, setVisible] = useState(!document.hidden)
  const dashboard = useDashboard().data,
    target = session.isAuthenticated && dashboard?.spotify ? 'self' : 'owner',
    key = ['now-playing', target]
  const read = ({ signal }: { signal: AbortSignal }) =>
    session.request<NowPlaying | null>(
      `/api/spotify/now-playing?target=${target}`,
      undefined,
      signal,
    )
  useEffect(() => {
    const changed = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  useEffect(
    () =>
      session.feeds.watchPoll(`now-playing-${target}`, () =>
        client
          .fetchQuery({
            queryKey: ['now-playing', target],
            queryFn: read,
            staleTime: 9000,
          })
          .catch(() => {}),
      ),
    [session.feeds, target, client, session.request],
  )
  return useQuery<NowPlaying | null>({
    queryKey: key,
    queryFn: read,
    enabled: visible && session.isLoaded,
    staleTime: 10000,
  })
}
function useCommand<TArgs, TResult>(
  path: (args: TArgs) => string,
  method: string,
  keys: string[],
  body: (args: TArgs) => unknown = (args) => args,
) {
  const { request } = useDataSession(),
    client = useQueryClient()
  return useMutation({
    mutationFn: (args: TArgs) =>
      request<TResult>(path(args), {
        method,
        body: method === 'DELETE' ? undefined : JSON.stringify(body(args)),
      }),
    onSettled: () =>
      Promise.all(
        keys.map((key) => client.invalidateQueries({ queryKey: [key] })),
      ),
  })
}
export function useSaveSettings() {
  return useCommand<Record<string, string | undefined>, { success: boolean }>(
    () => '/api/settings',
    'PATCH',
    ['settings'],
  )
}
export function useChangePermission() {
  return useCommand<{ userId: string; role: Role }, { success: boolean }>(
    (a) => `/api/admin/users/${a.userId}/permission`,
    'PATCH',
    ['admin-users', 'me'],
    (a) => ({ role: a.role }),
  )
}
export function useRunJob() {
  return useCommand<
    { kind: JobKind; shareCode?: string },
    Job | { jobs: Job[] }
  >(() => '/api/jobs', 'POST', ['jobs', 'matches'])
}
export function useSpotifyConnect() {
  const { request } = useDataSession()
  return async () => {
    const result = await request<{ url: string }>('/api/spotify/connect', {
      method: 'POST',
      body: '{}',
    })
    window.location.assign(result.url)
  }
}
export function useCreateNote() {
  const { request } = useDataSession(),
    client = useQueryClient(),
    me = useMe()
  return useMutation({
    mutationKey: ['notes-write'],
    mutationFn: (input: {
      title: string
      content: string
      accessLevel: Access
    }) =>
      request<Note>('/api/notes', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onMutate: async (input) => {
      await client.cancelQueries({ queryKey: ['notes'] })
      const temporary = crypto.randomUUID()
      client.setQueryData<Note[]>(['notes'], (previous) => [
        {
          _id: temporary,
          userId: me.data!._id,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          ...input,
        },
        ...(previous ?? []),
      ])
      return { temporary }
    },
    onSuccess: (note, _input, context) => {
      client.setQueryData<Note[]>(['notes'], (previous) =>
        (previous ?? []).map((row) =>
          row._id === context.temporary ? note : row,
        ),
      )
    },
    onError: (_error, _input, context) => {
      client.setQueryData<Note[]>(['notes'], (previous) =>
        (previous ?? []).filter((row) => row._id !== context?.temporary),
      )
    },
    onSettled: () =>
      client.isMutating({ mutationKey: ['notes-write'] }) === 1
        ? client.invalidateQueries({ queryKey: ['notes'] })
        : undefined,
  })
}
export function useDeleteNote() {
  const { request } = useDataSession(),
    client = useQueryClient()
  return useMutation({
    mutationKey: ['notes-write'],
    mutationFn: (noteId: string) =>
      request(`/api/notes/${noteId}`, { method: 'DELETE' }),
    onMutate: async (noteId) => {
      await client.cancelQueries({ queryKey: ['notes'] })
      const removed = client
        .getQueryData<Note[]>(['notes'])
        ?.find((n) => n._id === noteId)
      client.setQueryData<Note[]>(['notes'], (previous) =>
        (previous ?? []).filter((n) => n._id !== noteId),
      )
      return { removed }
    },
    onError: (_error, _id, context) => {
      if (context?.removed)
        client.setQueryData<Note[]>(['notes'], (previous) =>
          [...(previous ?? []), context.removed!].sort(
            (a, b) => b.createdAt - a.createdAt,
          ),
        )
    },
    onSettled: () =>
      client.isMutating({ mutationKey: ['notes-write'] }) === 1
        ? client.invalidateQueries({ queryKey: ['notes'] })
        : undefined,
  })
}
function useAdminQuery<T>(key: string, path: string, poll?: (data?: T) => number | false) {
  const session = useDataSession(),
    me = useMe()
  return useQuery<T>({
    queryKey: [key],
    enabled: session.isLoaded && !!me.data && ['admin', 'owner'].includes(me.data.role),
    queryFn: ({ signal }) => session.request<T>(path, undefined, signal),
    refetchInterval: poll ? (query) => poll(query.state.data) : false,
  })
}
export function useYoutubeAccounts() {
  return useAdminQuery<YoutubeAccount[]>('youtube-accounts', '/api/youtube/accounts')
}
// Syncs run in the background worker, so poll only while one is active.
export function useYoutubeSyncs() {
  return useAdminQuery<YoutubeSync[]>('youtube-syncs', '/api/youtube/syncs', (data) =>
    data?.some((s) => ['pending', 'running'].includes(s.state)) ? 5000 : false,
  )
}
export function useYoutubeConnect() {
  const { request } = useDataSession()
  return async () => {
    const result = await request<{ url: string }>('/api/youtube/connect', {
      method: 'POST',
      body: '{}',
    })
    window.location.assign(result.url)
  }
}
export function useAddYoutubeApiKey() {
  return useCommand<{ apiKey: string; channel: string }, YoutubeAccount>(
    () => '/api/youtube/api-key',
    'POST',
    ['youtube-accounts'],
  )
}
export function useRemoveYoutubeAccount() {
  return useCommand<string, { success: boolean }>(
    (id) => `/api/youtube/accounts/${id}`,
    'DELETE',
    ['youtube-accounts'],
  )
}
export interface YoutubeSyncRequest {
  sourceAccountId: string
  targetAccountId: string
  mode: YoutubeSyncMode
  existingPolicy: YoutubeExistingPolicy
  confirmDelete?: string
}
export function usePreviewYoutubeSync() {
  return useCommand<YoutubeSyncRequest, { steps: YoutubeSyncStep[] }>(
    () => '/api/youtube/syncs/preview',
    'POST',
    [],
  )
}
export function useStartYoutubeSync() {
  return useCommand<YoutubeSyncRequest, YoutubeSync>(
    () => '/api/youtube/syncs',
    'POST',
    ['youtube-syncs'],
  )
}
export function useCancelYoutubeSync() {
  return useCommand<string, { success: boolean }>(
    (id) => `/api/youtube/syncs/${id}/cancel`,
    'POST',
    ['youtube-syncs'],
    () => ({}),
  )
}
export const messageFor = (error: unknown) =>
  error instanceof ApiError || error instanceof Error
    ? error.message
    : 'Request failed'

import { Suspense, useState } from 'react'
import { useSearch } from '@tanstack/react-router'
import { formatDistanceToNow } from 'date-fns/formatDistanceToNow'
import {
  useMe,
  useYoutubeAccounts,
  useYoutubeSyncs,
  useYoutubeConnect,
  useAddYoutubeApiKey,
  useRemoveYoutubeAccount,
  usePreviewYoutubeSync,
  useStartYoutubeSync,
  useCancelYoutubeSync,
  messageFor,
  type YoutubeSyncRequest,
} from '../lib/data'
import type {
  YoutubeAccount,
  YoutubeExistingPolicy,
  YoutubeSync,
  YoutubeSyncMode,
  YoutubeSyncStep,
} from '../../shared/contracts'
import { Navbar } from '../../components/Navbar'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Badge } from '../../components/ui/badge'
import { Alert, AlertDescription } from '../../components/ui/alert'

const callbackErrors: Record<string, string> = {
  youtube_auth_failed: 'Google sign-in did not complete. Try again.',
  youtube_no_channel:
    'That Google account has no YouTube channel. Create one, then sign in again.',
}
const stateLabels: Record<YoutubeSync['state'], string> = {
  pending: 'Queued',
  running: 'Running',
  waiting_quota: 'Waiting for quota',
  succeeded: 'Done',
  failed: 'Failed',
}
const selectClass =
  'h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm'

function describeStep(step: YoutubeSyncStep, names: { source: string; target: string }) {
  if (step.op === 'delete') return `Delete "${step.title}" from ${names.target}`
  if (step.op === 'rename')
    return `Rename "${step.from}" on ${names.target} to "${step.to}"`
  const to = step.from === 'source' ? names.target : names.source,
    from = step.from === 'source' ? names.source : names.target
  return step.targetPlaylistId && !step.created
    ? `Merge "${step.title}" from ${from} into ${to}'s playlist of the same name`
    : `Copy "${step.title}" from ${from} to ${to}`
}

function AccountsCard({ accounts }: { accounts: YoutubeAccount[] }) {
  const connect = useYoutubeConnect(),
    addKey = useAddYoutubeApiKey(),
    remove = useRemoveYoutubeAccount(),
    [apiKey, setApiKey] = useState(''),
    [channel, setChannel] = useState(''),
    [message, setMessage] = useState('')
  return (
    <Card>
      <CardHeader>
        <CardTitle>Accounts</CardTitle>
        <CardDescription>
          Sign in with Google for every account that receives playlists. An API
          key can only read a channel&apos;s public playlists, so it works only
          as the source of a one-way sync.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No accounts connected yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border">
            {accounts.map((account) => (
              <li
                key={account._id}
                className="flex flex-wrap items-center justify-between gap-2 p-3"
              >
                <div className="min-w-0">
                  <p className="font-medium truncate">{account.channelTitle}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {account.channelId}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={account.kind === 'oauth' ? 'default' : 'secondary'}>
                    {account.kind === 'oauth' ? 'Signed in' : 'API key · read-only'}
                  </Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() =>
                      remove
                        .mutateAsync(account._id)
                        .catch((error) => setMessage(messageFor(error)))
                    }
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Button
          onClick={() => connect().catch((error) => setMessage(messageFor(error)))}
        >
          Sign in with Google
        </Button>
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault()
            setMessage('')
            try {
              const account = await addKey.mutateAsync({ apiKey, channel })
              setApiKey('')
              setChannel('')
              setMessage(`Added ${account.channelTitle}.`)
            } catch (error) {
              setMessage(messageFor(error))
            }
          }}
        >
          <p className="text-sm font-medium">Or add a read-only source with an API key</p>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Input
              type="password"
              placeholder="YouTube Data API key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              aria-label="YouTube API key"
              required
            />
            <Input
              placeholder="Channel ID (UC…) or @handle"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              aria-label="Channel ID or handle"
              required
            />
            <Button type="submit" variant="outline" disabled={addKey.isPending}>
              Add
            </Button>
          </div>
        </form>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

function SyncCard({
  accounts,
  busy,
}: {
  accounts: YoutubeAccount[]
  busy: boolean
}) {
  const preview = usePreviewYoutubeSync(),
    start = useStartYoutubeSync(),
    [sourceId, setSourceId] = useState(''),
    [targetId, setTargetId] = useState(''),
    [mode, setMode] = useState<YoutubeSyncMode>('full'),
    [policy, setPolicy] = useState<YoutubeExistingPolicy>('keep'),
    [confirm, setConfirm] = useState(''),
    [message, setMessage] = useState('')
  const source = accounts.find((a) => a._id === sourceId),
    target = accounts.find((a) => a._id === targetId),
    deleting = mode === 'one_way' && policy === 'delete'
  const problem = !source || !target
    ? 'Pick two accounts.'
    : source._id === target._id
      ? 'Pick two different accounts.'
      : target.kind !== 'oauth'
        ? `${target.channelTitle} must be signed in to receive playlists.`
        : mode === 'full' && source.kind !== 'oauth'
          ? 'A full sync writes to both accounts, so both must be signed in.'
          : deleting && confirm.trim() !== target.channelTitle.trim()
            ? `Type "${target.channelTitle}" to confirm deleting its playlists.`
            : null
  const payload: YoutubeSyncRequest = {
    sourceAccountId: sourceId,
    targetAccountId: targetId,
    mode,
    existingPolicy: policy,
    ...(deleting ? { confirmDelete: confirm } : {}),
  }
  const reset = () => {
    preview.reset()
    setMessage('')
  }
  const names = {
    source: source?.channelTitle ?? 'A',
    target: target?.channelTitle ?? 'B',
  }
  const option = (value: string, label: string) => (
    <option value={value}>{label}</option>
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sync playlists</CardTitle>
        <CardDescription>
          A one-time sync that runs in the background. Each video added costs
          50 of the 10,000 daily YouTube quota units, so large syncs pause and
          continue automatically after the daily reset.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm font-medium">
            <span>Account A {mode === 'one_way' && '(source)'}</span>
            <select
              className={selectClass}
              value={sourceId}
              onChange={(e) => {
                setSourceId(e.target.value)
                reset()
              }}
            >
              {option('', 'Choose an account')}
              {accounts.map((a) =>
                option(a._id, `${a.channelTitle}${a.kind === 'api_key' ? ' (API key)' : ''}`),
              )}
            </select>
          </label>
          <label className="space-y-1 text-sm font-medium">
            <span>Account B {mode === 'one_way' && '(receives)'}</span>
            <select
              className={selectClass}
              value={targetId}
              onChange={(e) => {
                setTargetId(e.target.value)
                setConfirm('')
                reset()
              }}
            >
              {option('', 'Choose an account')}
              {accounts
                .filter((a) => a.kind === 'oauth')
                .map((a) => option(a._id, a.channelTitle))}
            </select>
          </label>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium mb-1">Mode</legend>
          {(
            [
              ['full', 'Full', 'Copy A’s playlists to B and B’s to A. Playlists with the same name are merged. Nothing is removed.'],
              ['one_way', 'One way (A → B)', 'Copy A’s playlists to B. A’s version becomes the playlist with that name on B.'],
            ] as const
          ).map(([value, label, help]) => (
            <label key={value} className="flex gap-2 text-sm">
              <input
                type="radio"
                name="mode"
                checked={mode === value}
                onChange={() => {
                  setMode(value)
                  reset()
                }}
              />
              <span>
                <span className="font-medium">{label}</span>
                <span className="block text-muted-foreground">{help}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {mode === 'one_way' && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium mb-1">
              Playlists already on {names.target}
            </legend>
            {(
              [
                ['keep', 'Leave them alone', 'If a name matches one from A, the existing playlist is renamed with a “(before sync date)” suffix.'],
                ['delete', 'Delete them', `Every playlist ${names.target} owns is deleted before A’s are copied. This cannot be undone.`],
              ] as const
            ).map(([value, label, help]) => (
              <label key={value} className="flex gap-2 text-sm">
                <input
                  type="radio"
                  name="policy"
                  checked={policy === value}
                  onChange={() => {
                    setPolicy(value)
                    reset()
                  }}
                />
                <span>
                  <span className="font-medium">{label}</span>
                  <span className="block text-muted-foreground">{help}</span>
                </span>
              </label>
            ))}
            {deleting && target && (
              <Input
                placeholder={`Type ${target.channelTitle} to confirm`}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                aria-label="Confirm channel name"
              />
            )}
          </fieldset>
        )}
        {problem && (sourceId || targetId) && (
          <p className="text-sm text-muted-foreground">{problem}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!!problem || preview.isPending}
            onClick={() =>
              preview
                .mutateAsync(payload)
                .catch((error) => setMessage(messageFor(error)))
            }
          >
            {preview.isPending ? 'Reading playlists…' : 'Preview changes'}
          </Button>
          <Button
            variant={deleting ? 'destructive' : 'default'}
            disabled={!!problem || busy || start.isPending}
            onClick={async () => {
              setMessage('')
              try {
                await start.mutateAsync(payload)
                setMessage('Sync started. Progress appears below.')
                setConfirm('')
                preview.reset()
              } catch (error) {
                setMessage(messageFor(error))
              }
            }}
          >
            Start sync
          </Button>
        </div>
        {busy && (
          <p className="text-sm text-muted-foreground">
            A sync is already in progress. Wait for it to finish or cancel it.
          </p>
        )}
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
        {preview.data && (
          <div className="space-y-2">
            <p className="text-sm font-medium">
              {preview.data.steps.length
                ? `${preview.data.steps.length} planned changes`
                : 'Nothing to change.'}
            </p>
            <ul className="max-h-72 overflow-y-auto rounded-md border text-sm divide-y divide-border">
              {preview.data.steps.map((step, i) => (
                <li key={i} className={`p-2 ${step.op === 'delete' ? 'text-destructive' : ''}`}>
                  {describeStep(step, names)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function HistoryCard({
  syncs,
  accounts,
}: {
  syncs: YoutubeSync[]
  accounts: YoutubeAccount[]
}) {
  const cancel = useCancelYoutubeSync(),
    name = (id?: string) =>
      accounts.find((a) => a._id === id)?.channelTitle ?? 'removed account'
  if (!syncs.length) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent syncs</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-4">
          {syncs.map((sync) => {
            const steps = sync.steps ?? [],
              done = steps.filter((s) => s.done).length,
              added = steps.reduce((n, s) => n + (s.op === 'copy' ? (s.added ?? 0) : 0), 0),
              active = ['pending', 'running', 'waiting_quota'].includes(sync.state)
            return (
              <li key={sync._id} className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">
                    {name(sync.sourceAccountId)}{' '}
                    {sync.mode === 'full' ? '⇄' : '→'} {name(sync.targetAccountId)}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {sync.mode === 'full'
                        ? 'full'
                        : `one way, ${sync.existingPolicy === 'delete' ? 'delete existing' : 'keep existing'}`}
                    </span>
                  </p>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={
                        sync.state === 'failed'
                          ? 'destructive'
                          : sync.state === 'succeeded'
                            ? 'default'
                            : 'secondary'
                      }
                    >
                      {stateLabels[sync.state]}
                    </Badge>
                    {active && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={cancel.isPending}
                        onClick={() => cancel.mutate(sync._id)}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </div>
                {steps.length > 0 && (
                  <>
                    <progress
                      className="w-full h-2"
                      value={done}
                      max={steps.length}
                      aria-label="Sync progress"
                    />
                    <p className="text-xs text-muted-foreground">
                      {done} of {steps.length} steps · {added} videos added
                    </p>
                  </>
                )}
                <p className="text-xs text-muted-foreground">
                  Started {formatDistanceToNow(sync.createdAt, { addSuffix: true })}
                  {sync.state === 'waiting_quota' && sync.resumeAt
                    ? ` · resumes ${formatDistanceToNow(sync.resumeAt, { addSuffix: true })}`
                    : ''}
                </p>
                {sync.error && sync.state !== 'succeeded' && (
                  <p className="text-xs">{sync.error}</p>
                )}
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}

function YoutubePage() {
  const me = useMe(),
    search = useSearch({ from: '/youtube' }),
    accounts = useYoutubeAccounts(),
    syncs = useYoutubeSyncs()
  const allowed = !!me.data && ['admin', 'owner'].includes(me.data.role)
  const busy = !!syncs.data?.some((s) =>
    ['pending', 'running', 'waiting_quota'].includes(s.state),
  )
  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-grow w-full max-w-5xl mx-auto px-4 py-8 space-y-6">
        <h1 className="text-3xl font-bold">YouTube playlist sync</h1>
        {!allowed ? (
          <Card>
            <CardContent className="py-8 flex items-center justify-center">
              <p>
                {me.isPending
                  ? 'Loading...'
                  : me.data
                    ? 'This page requires admin permissions.'
                    : 'Sign in to sync playlists.'}
              </p>
            </CardContent>
          </Card>
        ) : (
          <>
            {search.youtube === 'connected' && (
              <Alert>
                <AlertDescription>YouTube account connected.</AlertDescription>
              </Alert>
            )}
            {search.error && (
              <Alert variant="destructive">
                <AlertDescription>
                  {callbackErrors[search.error] ?? 'Google sign-in failed.'}
                </AlertDescription>
              </Alert>
            )}
            {accounts.error && (
              <Alert variant="destructive">
                <AlertDescription>{messageFor(accounts.error)}</AlertDescription>
              </Alert>
            )}
            <AccountsCard accounts={accounts.data ?? []} />
            <SyncCard accounts={accounts.data ?? []} busy={busy} />
            <HistoryCard syncs={syncs.data ?? []} accounts={accounts.data ?? []} />
          </>
        )}
      </main>
    </div>
  )
}

export default function YoutubePageWrapper() {
  return (
    <Suspense>
      <YoutubePage />
    </Suspense>
  )
}

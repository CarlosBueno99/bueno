import {
  useMe,
  useSettings,
  useMatches,
  useJobs,
  useAdminUsers,
  useRunJob,
  useChangePermission,
  useSpotifyConnect,
  messageFor,
} from '../lib/data'
import type { Role, Match } from '../../shared/contracts'

import { useNavigate, useSearch } from '@tanstack/react-router'
import { Navbar } from '../../components/Navbar'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardFooter,
} from '../../components/ui/card'
import { useEffect, useState, Suspense } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'

import { Badge } from '../../components/ui/badge'
import { formatDistanceToNow } from 'date-fns/formatDistanceToNow'

function AdminPage() {
  const navigate = useNavigate()
  const me = useMe()
  const user = me.data
  const permission = user?.role
  const updateUserPermission = useChangePermission()
  const searchParams = useSearch({ from: '/admin' })
  const runJob = useRunJob()
  const connectSpotify = useSpotifyConnect()
  const adminUsers = useAdminUsers().data
  const jobQuery = useJobs()
  const jobs = jobQuery.data
  const [email, setEmail] = useState('')
  const [newPermission, setNewPermission] = useState<Role>('viewer')
  const [errorMessage, setErrorMessage] = useState('')
  const [successMessage, setSuccessMessage] = useState('')

  const [shareCode, setShareCode] = useState('')
  const [cs2Loading, setCs2Loading] = useState(false)
  const [cs2Error, setCs2Error] = useState('')

  const [matchesLoading, setMatchesLoading] = useState(false)
  const [matchesError, setMatchesError] = useState('')

  const [archiveLoading, setArchiveLoading] = useState(false)
  const [archiveError, setArchiveError] = useState('')

  const websiteSettings = useSettings().data
  const spotifyStatus = websiteSettings
  const savedMatches = useMatches().data

  useEffect(() => {
    if (user && !['admin', 'owner'].includes(user.role)) {
      navigate({ to: '/' })
    }
  }, [permission, user, navigate])

  useEffect(() => {
    if (searchParams.spotify === 'connected') {
      setSuccessMessage(
        'Spotify connected successfully! Your token is up to date.',
      )
      if (user?._id) {
        runJob.mutate({ kind: 'spotify' })
      }
      navigate({
        to: '/admin',
        search: { spotify: undefined, error: undefined },
        replace: true,
      })
    }
  }, [searchParams.spotify, navigate, user?._id, runJob.mutate])

  if (!user || !permission) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-grow w-full max-w-5xl mx-auto px-4">
          <h1 className="text-3xl font-bold mb-8">Admin Dashboard</h1>
          <Card>
            <CardContent className="py-8 flex items-center justify-center">
              <p>
                {me.error?.message ??
                  (me.isPending
                    ? 'Loading...'
                    : 'Sign in to view admin tools.')}
              </p>
            </CardContent>
          </Card>
        </main>
      </div>
    )
  }

  if (!['admin', 'owner'].includes(permission)) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-grow w-full max-w-5xl mx-auto px-4">
          <h1 className="text-3xl font-bold mb-8">Admin Dashboard</h1>
          <Card>
            <CardContent className="py-8 flex items-center justify-center">
              <p>You need admin permissions to view this page.</p>
            </CardContent>
          </Card>
        </main>
      </div>
    )
  }

  const handleUpdatePermission = async () => {
    try {
      setErrorMessage('')
      setSuccessMessage('')
      const target = adminUsers?.find((candidate) => candidate._id === email)
      if (!target) throw new Error('Select a user.')
      await updateUserPermission.mutateAsync({
        userId: target._id,
        role: newPermission,
      })
      setSuccessMessage(
        `Successfully updated user permission to ${newPermission}`,
      )
      setEmail('')
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unknown error occurred',
      )
    }
  }

  const handleFetchDemoUrl = async () => {
    if (!shareCode) {
      setCs2Error('Please enter a share code.')
      return
    }
    setCs2Loading(true)
    setCs2Error('')
    try {
      await runJob.mutateAsync({ kind: 'cs2', shareCode })
      setSuccessMessage('CS2 job queued. Match details will update below.')
    } catch (error) {
      setCs2Error(messageFor(error))
    } finally {
      setCs2Loading(false)
    }
  }
  const handleFetchRecentMatches = async () => {
    setMatchesLoading(true)
    setMatchesError('')
    try {
      await runJob.mutateAsync({ kind: 'cs2' })
      setSuccessMessage('CS2 processing queued. Progress will update below.')
    } catch (error) {
      setMatchesError(messageFor(error))
    } finally {
      setMatchesLoading(false)
    }
  }
  const handleArchiveDemos = async () => {
    setArchiveLoading(true)
    setArchiveError('')
    try {
      await runJob.mutateAsync({ kind: 'cs2' })
      setSuccessMessage('CS2 processing queued. Progress will update below.')
    } catch (error) {
      setArchiveError(messageFor(error))
    } finally {
      setArchiveLoading(false)
    }
  }
  const getMatchResult = (
    match: Match,
  ): { won: boolean | null; score: string } => {
    if (match.matchResult === undefined || match.targetPlayerTeam === undefined)
      return { won: null, score: '' }
    const won = match.matchResult === match.targetPlayerTeam
    let score = ''
    if (match.teamScores && match.teamScores.length === 2) {
      score =
        match.targetPlayerTeam === 1
          ? `${match.teamScores[0]}-${match.teamScores[1]}`
          : `${match.teamScores[1]}-${match.teamScores[0]}`
    }
    return { won, score }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-grow w-full max-w-5xl mx-auto px-4 py-8">
        <h1 className="text-3xl font-bold mb-8">Admin Dashboard</h1>
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Background jobs</CardTitle>
          </CardHeader>
          <CardContent>
            {jobQuery.error && <p role="alert">{jobQuery.error.message}</p>}
            {jobs?.length ? (
              jobs.map((job) => (
                <p key={job._id} className="text-sm py-1">
                  {job.kind}: {job.state}
                  {job.error ? ` — ${job.error}` : ''}
                  {job.result
                    ? ` — ${Object.entries(job.result)
                        .map(([key, value]) => `${key}: ${value}`)
                        .join(', ')}`
                    : ''}
                </p>
              ))
            ) : (
              <p>No jobs yet.</p>
            )}
          </CardContent>
        </Card>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Manage User Permissions</CardTitle>
              <CardDescription>
                Change a user's permission level
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div className="space-y-2">
                  <label htmlFor="email" className="text-sm font-medium">
                    User
                  </label>
                  <select
                    id="email"
                    className="w-full p-2 border rounded-md"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  >
                    <option value="">Select a user</option>
                    {adminUsers?.map((candidate) => (
                      <option key={candidate._id} value={candidate._id}>
                        {candidate.name || candidate.email || candidate._id} (
                        {candidate.role})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label htmlFor="permission" className="text-sm font-medium">
                    New Permission Level
                  </label>
                  <select
                    id="permission"
                    value={newPermission}
                    onChange={(e) => setNewPermission(e.target.value as Role)}
                    className="w-full p-2 border rounded-md"
                  >
                    <option value="viewer">Viewer</option>
                    <option value="editor">Editor</option>
                    <option value="admin">Admin</option>
                    {permission === 'owner' && (
                      <option value="owner">Owner</option>
                    )}
                  </select>
                </div>
                {errorMessage && (
                  <div className="p-3 bg-red-100 text-red-700 rounded-md text-sm">
                    {errorMessage}
                  </div>
                )}
                {successMessage && (
                  <div className="p-3 bg-green-100 text-green-700 rounded-md text-sm">
                    {successMessage}
                  </div>
                )}
              </div>
            </CardContent>
            <CardFooter>
              <Button onClick={handleUpdatePermission} disabled={!email}>
                Update Permission
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Administrative Control</CardTitle>
              <CardDescription>
                Your current permission level: {permission}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p>As an administrator, you can:</p>
              <ul className="list-disc pl-5 mt-2 space-y-1">
                <li>Change user permission levels</li>
                <li>Manage system settings</li>
                <li>Monitor site activity</li>
                <li>Configure security policies</li>
              </ul>
              <div className="mt-6">
                <p className="font-medium">Permission hierarchy:</p>
                <div className="flex flex-col gap-2 mt-2">
                  <Badge variant="outline" className="justify-start">
                    Viewer - Basic read access
                  </Badge>
                  <Badge variant="outline" className="justify-start">
                    Editor - Content management
                  </Badge>
                  <Badge variant="secondary" className="justify-start">
                    Admin - System administration (You are here)
                  </Badge>
                  <Badge variant="outline" className="justify-start">
                    Owner - Full system control
                  </Badge>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Spotify Connect Card */}
        <div className="mt-8">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Spotify Integration</CardTitle>
                  <CardDescription>
                    Connect your admin account to Spotify to enable site-wide
                    Spotify features.
                  </CardDescription>
                </div>
                <div className="flex flex-col items-end gap-1">
                  {spotifyStatus === undefined ? (
                    <Badge
                      variant="secondary"
                      className="bg-gray-400 text-white"
                    >
                      Loading...
                    </Badge>
                  ) : spotifyStatus === null ? (
                    <Badge
                      variant="secondary"
                      className="bg-gray-400 text-white"
                    >
                      Unknown
                    </Badge>
                  ) : spotifyStatus.isConnected ? (
                    <Badge className="bg-green-600">Connected</Badge>
                  ) : (
                    <Badge variant="destructive">Not Connected</Badge>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {spotifyStatus === undefined ? (
                <div className="flex items-center gap-3 p-3 bg-gray-50 border border-gray-200 rounded-md">
                  <div className="w-3 h-3 bg-gray-400 rounded-full animate-pulse"></div>
                  <p className="text-sm font-medium text-gray-600">
                    Checking Spotify connection...
                  </p>
                </div>
              ) : spotifyStatus?.isConnected ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-3 p-3 bg-green-50 border border-green-200 rounded-md">
                    <div className="w-3 h-3 bg-green-500 rounded-full animate-pulse"></div>
                    <div>
                      <p className="text-sm font-medium text-green-800">
                        Spotify is connected
                      </p>
                      {spotifyStatus.lastDataUpdate && (
                        <p className="text-xs text-green-600">
                          Last synced{' '}
                          {formatDistanceToNow(spotifyStatus.lastDataUpdate)}{' '}
                          ago
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      onClick={() => {
                        if (user?._id) {
                          runJob.mutate({ kind: 'spotify' })
                          setSuccessMessage('Refreshing Spotify data...')
                        }
                      }}
                    >
                      Refresh Data Now
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() =>
                        connectSpotify().catch((error) =>
                          setErrorMessage(messageFor(error)),
                        )
                      }
                    >
                      Reconnect
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center gap-3 p-3 bg-red-50 border border-red-200 rounded-md">
                    <div className="w-3 h-3 bg-red-500 rounded-full"></div>
                    <div>
                      <p className="text-sm font-medium text-red-800">
                        Spotify is not connected
                      </p>
                      <p className="text-xs text-red-600">
                        Connect your Spotify account to enable music features
                      </p>
                    </div>
                  </div>
                  <Button
                    onClick={() =>
                      connectSpotify().catch((error) =>
                        setErrorMessage(messageFor(error)),
                      )
                    }
                  >
                    Connect to Spotify
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* CS2 Demo Lookup Card */}
        <div className="mt-8">
          <Card>
            <CardHeader>
              <CardTitle>CS2 Demo Lookup</CardTitle>
              <CardDescription>
                Paste a CS2 match share code to get the demo download link.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div className="space-y-2">
                  <label htmlFor="shareCode" className="text-sm font-medium">
                    Share Code
                  </label>
                  <Input
                    id="shareCode"
                    type="text"
                    placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx"
                    value={shareCode}
                    onChange={(e) => setShareCode(e.target.value)}
                  />
                </div>
                {cs2Error && (
                  <div className="p-3 bg-red-100 text-red-700 rounded-md text-sm">
                    {cs2Error}
                  </div>
                )}
              </div>
            </CardContent>
            <CardFooter>
              <Button
                onClick={handleFetchDemoUrl}
                disabled={cs2Loading || !shareCode}
              >
                {cs2Loading ? 'Queueing...' : 'Queue Demo Lookup'}
              </Button>
            </CardFooter>
          </Card>
        </div>

        {/* CS2 Recent Matches Card */}
        <div className="mt-8">
          <Card>
            <CardHeader>
              <CardTitle>CS2 Match History</CardTitle>
              <CardDescription>
                View and fetch CS2 matches with demo download links.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <p className="text-sm">
                  Processing uses the Steam ID, authentication token, and last
                  share code saved in Settings. Current Steam ID:{' '}
                  {websiteSettings?.steamId || '(not configured)'}
                </p>
                {matchesError && (
                  <div className="p-3 bg-red-100 text-red-700 rounded-md text-sm">
                    {matchesError}
                  </div>
                )}
                {archiveError && (
                  <p role="alert" className="text-red-700">
                    {archiveError}
                  </p>
                )}
                {savedMatches && savedMatches.length > 0 ? (
                  <div className="space-y-3">
                    <p className="font-medium text-sm text-gray-600">
                      {savedMatches.length} saved matches (
                      {
                        savedMatches.filter(
                          (m: (typeof savedMatches)[0]) => m.demoUrl,
                        ).length
                      }{' '}
                      with demo links,{' '}
                      {
                        savedMatches.filter(
                          (m: (typeof savedMatches)[0]) => m.s3ObjectKey,
                        ).length
                      }{' '}
                      archived)
                    </p>
                    <div className="max-h-96 overflow-y-auto space-y-2">
                      {[...savedMatches]
                        .sort((a, b) => {
                          const timeA = a.matchTime
                            ? new Date(a.matchTime).getTime()
                            : 0
                          const timeB = b.matchTime
                            ? new Date(b.matchTime).getTime()
                            : 0
                          return timeB - timeA
                        })
                        .map((match, idx) => {
                          const matchDate = match.matchTime
                            ? new Date(match.matchTime)
                            : null
                          const thirtyDaysAgo = new Date()
                          thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
                          const isExpired =
                            matchDate && matchDate < thirtyDaysAgo
                          const { won, score } = getMatchResult(match)
                          return (
                            <div
                              key={match.shareCode || match.matchId || idx}
                              className="p-3 bg-gray-50 rounded-md border"
                            >
                              <div className="flex flex-col gap-1">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-medium">
                                      {match.matchTime
                                        ? new Date(
                                            match.matchTime,
                                          ).toLocaleDateString()
                                        : `Match #${idx + 1}`}
                                    </span>
                                    {won !== null && (
                                      <Badge
                                        variant="outline"
                                        className={
                                          won
                                            ? 'bg-green-100 text-green-800 border-green-300'
                                            : 'bg-red-100 text-red-800 border-red-300'
                                        }
                                      >
                                        {won ? 'W' : 'L'} {score}
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1">
                                    {match.s3ObjectKey ? (
                                      <Badge className="bg-purple-600">
                                        Archived
                                      </Badge>
                                    ) : match.demoUrl ? (
                                      isExpired ? (
                                        <Badge
                                          variant="outline"
                                          className="bg-yellow-100 text-yellow-800 border-yellow-300"
                                        >
                                          Expired
                                        </Badge>
                                      ) : (
                                        <Badge
                                          variant="outline"
                                          className="bg-blue-100 text-blue-800 border-blue-300"
                                        >
                                          Ready to archive
                                        </Badge>
                                      )
                                    ) : match.demoUrlStatus === 'pending' ? (
                                      <Badge variant="outline">
                                        Fetching demo URL
                                      </Badge>
                                    ) : (
                                      <Badge variant="secondary">
                                        Demo URL missing
                                      </Badge>
                                    )}
                                  </div>
                                </div>
                                {match.playerStats && (
                                  <div className="text-xs text-gray-600 flex gap-3">
                                    <span>K: {match.playerStats.kills}</span>
                                    <span>D: {match.playerStats.deaths}</span>
                                    <span>A: {match.playerStats.assists}</span>
                                    <span>
                                      HS: {match.playerStats.headshots}
                                    </span>
                                    {match.playerStats.mvps > 0 && (
                                      <span className="text-yellow-600">
                                        ★ {match.playerStats.mvps}
                                      </span>
                                    )}
                                  </div>
                                )}
                                <span className="text-xs text-gray-500 font-mono">
                                  {match.shareCode}
                                </span>
                                {match.demoUrl && !match.s3ObjectKey && (
                                  <a
                                    href={match.demoUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-600 hover:text-blue-800 underline text-sm break-all mt-1"
                                  >
                                    Download Demo
                                  </a>
                                )}
                                {match.s3ObjectKey && (
                                  <span className="text-xs text-purple-600 break-all">
                                    {match.s3ObjectKey}
                                  </span>
                                )}
                                {match.demoUrlError && !match.demoUrl && (
                                  <span className="text-xs text-red-600">
                                    {match.demoUrlError}
                                  </span>
                                )}
                                {match.archiveError && !match.s3ObjectKey && (
                                  <span className="text-xs text-red-600">
                                    Archive failed: {match.archiveError}
                                  </span>
                                )}
                              </div>
                            </div>
                          )
                        })}
                    </div>
                  </div>
                ) : (
                  <div className="p-4 bg-gray-50 rounded-md text-center text-gray-500 text-sm">
                    No saved matches yet. Enter your credentials above and click
                    "Fetch New Matches" to get started.
                  </div>
                )}
              </div>
            </CardContent>
            <CardFooter className="flex flex-col items-start gap-2">
              {!websiteSettings?.hasShareCodeAuthToken && (
                <p className="text-xs text-yellow-600">
                  Save your CS2 authentication token in Settings to fetch new
                  matches.
                </p>
              )}
              <div className="flex gap-2">
                <Button
                  onClick={handleFetchRecentMatches}
                  disabled={
                    matchesLoading ||
                    !websiteSettings?.hasShareCodeAuthToken ||
                    !websiteSettings?.steamId
                  }
                >
                  {matchesLoading
                    ? 'Fetching...'
                    : savedMatches && savedMatches.length > 0
                      ? 'Fetch New Matches'
                      : 'Fetch Matches'}
                </Button>
                {savedMatches &&
                  savedMatches.some(
                    (m: (typeof savedMatches)[0]) => !m.s3ObjectKey,
                  ) && (
                    <Button
                      variant="outline"
                      onClick={handleArchiveDemos}
                      disabled={archiveLoading}
                    >
                      {archiveLoading ? 'Processing...' : 'Run CS2 Automation'}
                    </Button>
                  )}
              </div>
              <p className="text-xs text-gray-500">
                {savedMatches && savedMatches.length > 0
                  ? 'Will fetch matches newer than the latest saved match.'
                  : 'First fetch requires a starting share code.'}
              </p>
            </CardFooter>
          </Card>
        </div>
      </main>
    </div>
  )
}

function AdminPageWrapper() {
  return (
    <Suspense>
      <AdminPage />
    </Suspense>
  )
}

export default AdminPageWrapper

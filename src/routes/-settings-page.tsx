import { useMe, useSettings, useSaveSettings, messageFor } from '../lib/data'

import { useNavigate } from '@tanstack/react-router'
import { Navbar } from '../../components/Navbar'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardFooter,
} from '../../components/ui/card'
import { useEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Badge } from '../../components/ui/badge'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../components/ui/tabs'

function OwnerPage() {
  const navigate = useNavigate()
  const me = useMe()
  const user = me.data
  const permission = user?.role
  const save = useSaveSettings()
  const cs2Settings = useSettings().data
  const [saveMessage, setSaveMessage] = useState('')
  const saveWebsiteSettings = async (
    input: Record<string, string | undefined>,
  ) => {
    setSaveMessage('')
    try {
      await save.mutateAsync(input)
      setSteamApiKey('')
      setShareCodeAuthToken('')
      setSaveMessage('Settings saved.')
    } catch (error) {
      setSaveMessage(messageFor(error))
    }
  }
  const saveCs2Settings = saveWebsiteSettings
  const [steamApiKey, setSteamApiKey] = useState('')
  const [steamId, setSteamId] = useState('')
  const [lastShareCode, setLastShareCode] = useState('')
  const [shareCodeAuthToken, setShareCodeAuthToken] = useState('')
  const [cs2SettingsLoaded, setCs2SettingsLoaded] = useState(false)

  useEffect(() => {
    if (cs2Settings && !cs2SettingsLoaded) {
      setLastShareCode(cs2Settings.lastShareCode ?? '')
      setSteamId(cs2Settings.steamId ?? '')
      setCs2SettingsLoaded(true)
    }
  }, [cs2Settings, cs2SettingsLoaded])

  useEffect(() => {
    if (user && user.role !== 'owner') {
      navigate({ to: '/' })
    }
  }, [permission, user, navigate])

  if (!user || !permission) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-grow w-full max-w-5xl mx-auto px-4 py-8">
          <h1 className="text-3xl font-bold mb-8">Owner Dashboard</h1>
          <Card>
            <CardContent className="py-8 flex items-center justify-center">
              <p>
                {me.error?.message ??
                  (me.isPending ? 'Loading...' : 'Sign in to view settings.')}
              </p>
            </CardContent>
          </Card>
        </main>
      </div>
    )
  }

  if (permission !== 'owner') {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-grow w-full max-w-5xl mx-auto px-4 py-8">
          <h1 className="text-3xl font-bold mb-8">Owner Dashboard</h1>
          <Card>
            <CardContent className="py-8 flex items-center justify-center">
              <p>This page requires owner permissions.</p>
            </CardContent>
          </Card>
        </main>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-grow w-full max-w-5xl mx-auto px-4 py-8">
        <h1 className="text-3xl font-bold mb-8">Owner Dashboard</h1>
        {saveMessage && (
          <p role="status" className="mb-4">
            {saveMessage}
          </p>
        )}
        <Tabs defaultValue="api-keys">
          <TabsList className="mb-6">
            <TabsTrigger value="api-keys">API Keys</TabsTrigger>
            <TabsTrigger value="deployment">Deployment</TabsTrigger>
            <TabsTrigger value="security">Security</TabsTrigger>
          </TabsList>

          <TabsContent value="api-keys">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>API Key Management</CardTitle>
                  <CardDescription>
                    Update credentials for external services. Leave a secret
                    blank to keep the saved value.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <label htmlFor="steam-key" className="text-sm font-medium">
                      Steam API Key
                    </label>
                    <div className="flex gap-2">
                      <Input
                        placeholder={
                          cs2Settings?.hasSteamApiKey
                            ? 'Saved — enter a replacement'
                            : 'Enter API key'
                        }
                        id="steam-key"
                        type="password"
                        value={steamApiKey}
                        onChange={(e) => setSteamApiKey(e.target.value)}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          saveWebsiteSettings({
                            steamApiKey: steamApiKey || undefined,
                            steamId: steamId || undefined,
                          })
                        }
                      >
                        Update
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label htmlFor="steam-id" className="text-sm font-medium">
                      Steam ID
                    </label>
                    <div className="flex gap-2">
                      <Input
                        id="steam-id"
                        type="text"
                        value={steamId}
                        onChange={(e) => setSteamId(e.target.value)}
                        placeholder="Enter your 17-digit Steam ID"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          saveWebsiteSettings({
                            steamApiKey: steamApiKey || undefined,
                            steamId: steamId || undefined,
                          })
                        }
                      >
                        Update
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>CS2 Match History</CardTitle>
                  <CardDescription>
                    Configure settings for fetching your CS2 match history
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <label
                      htmlFor="last-share-code"
                      className="text-sm font-medium"
                    >
                      Last Known Share Code
                    </label>
                    <Input
                      id="last-share-code"
                      type="text"
                      value={lastShareCode}
                      onChange={(e) => setLastShareCode(e.target.value)}
                      placeholder="CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx"
                    />
                  </div>
                  <div className="space-y-2">
                    <label
                      htmlFor="share-code-auth-token"
                      className="text-sm font-medium"
                    >
                      Match History Authentication Token
                    </label>
                    <Input
                      id="share-code-auth-token"
                      type="password"
                      value={shareCodeAuthToken}
                      onChange={(e) => setShareCodeAuthToken(e.target.value)}
                      placeholder={
                        cs2Settings?.hasShareCodeAuthToken
                          ? 'Saved — enter a replacement'
                          : 'XXXX-XXXXX-XXXX'
                      }
                    />
                  </div>
                </CardContent>
                <CardFooter>
                  <Button
                    onClick={() =>
                      saveCs2Settings({
                        lastShareCode: lastShareCode || undefined,
                        shareCodeAuthToken: shareCodeAuthToken || undefined,
                      })
                    }
                  >
                    Save CS2 Settings
                  </Button>
                </CardFooter>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Owner Privileges</CardTitle>
                  <CardDescription>
                    Your current permission level: {permission}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <p>As the owner, you have full access to:</p>
                  <ul className="list-disc pl-5 mt-2 space-y-1">
                    <li>Manage all API keys and secrets</li>
                    <li>Manage application permissions</li>
                    <li>Grant owner permissions to others</li>
                    <li>Access all restricted areas</li>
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
                      <Badge variant="outline" className="justify-start">
                        Admin - System administration
                      </Badge>
                      <Badge variant="default" className="justify-start">
                        Owner - Full system control (You are here)
                      </Badge>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="deployment">
            <Card>
              <CardHeader>
                <CardTitle>Deployment Information</CardTitle>
                <CardDescription>
                  Details about your current deployment
                </CardDescription>
              </CardHeader>
              <CardContent>
                <p>
                  Deployment history is available in your hosting provider
                  dashboard.
                </p>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="security">
            <Card>
              <CardHeader>
                <CardTitle>Security Settings</CardTitle>
                <CardDescription>
                  Configure security policies and access controls
                </CardDescription>
              </CardHeader>
              <CardContent>
                <p>
                  Login methods, session duration, and multi-factor
                  authentication are managed in Clerk.
                </p>
                <p className="mt-3">
                  Manage application roles from the Admin dashboard.
                </p>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  )
}

export default OwnerPage

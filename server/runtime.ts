import { createClerkClient } from '@clerk/backend'
import { createApp } from './app'
import { readConfig } from './config'
import { createDatabase } from './db/client'
import { clerkAuthenticator } from './auth/identity'
let application: ReturnType<typeof createApp> | undefined
export function getApp() {
  if (!application) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
    const config = readConfig(),
      { db } = createDatabase(process.env.DATABASE_URL),
      clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY })
    application = createApp({
      db,
      config,
      authenticate: clerkAuthenticator(config),
      verifySession: async (subject, sessionId) => {
        const session = await clerk.sessions.getSession(sessionId)
        return (
          session.userId === subject &&
          session.status === 'active' &&
          session.expireAt > Date.now()
        )
      },
    })
  }
  return application
}

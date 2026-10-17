import { createClerkClient } from '@clerk/backend'
import type { Config } from '../config'
export interface Identity {
  subject: string
  sessionId: string
  name?: string
  email?: string
  image?: string
}
export function clerkAuthenticator(config: Config) {
  const clerk = createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY,
    publishableKey: process.env.VITE_CLERK_PUBLISHABLE_KEY,
  })
  return async (request: Request): Promise<Identity | null> => {
    const state = await clerk.authenticateRequest(request, {
      authorizedParties: config.origins,
      audience: process.env.CLERK_AUDIENCE || undefined,
      acceptsToken: 'session_token',
    })
    const auth = state.toAuth()
    if (!auth?.userId || !auth.sessionId) return null
    return { subject: auth.userId, sessionId: auth.sessionId }
  }
}

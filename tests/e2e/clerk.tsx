import {
  createContext,
  useContext,
  useState,
  useCallback,
  type ReactNode,
} from 'react'
const Context = createContext<any>(null)
export function ClerkProvider({ children }: { children: ReactNode }) {
  const [subject, setSubject] = useState<string | null>(
    localStorage.getItem('test-subject'),
  )
  const getToken = useCallback(async () => subject, [subject])
  return (
    <Context.Provider value={{ subject, setSubject, getToken }}>
      <div>
        <button
          onClick={() => {
            localStorage.removeItem('test-subject')
            setSubject(null)
          }}
        >
          Test sign out
        </button>
        <button
          onClick={() => {
            localStorage.setItem('test-subject', 'user_viewer')
            setSubject('user_viewer')
          }}
        >
          Test switch to viewer
        </button>
      </div>
      {children}
    </Context.Provider>
  )
}
export function useAuth() {
  const c = useContext(Context)
  return { userId: c.subject, isLoaded: true, getToken: c.getToken }
}
export function useUser() {
  const c = useContext(Context)
  return {
    user: c.subject
      ? {
          id: c.subject,
          fullName: c.subject,
          username: c.subject,
          primaryEmailAddress: { emailAddress: `${c.subject}@example.test` },
          imageUrl: undefined,
        }
      : null,
  }
}
export function SignInButton({ children }: { children: ReactNode }) {
  return <>{children}</>
}
export function UserButton() {
  return <span>Signed in</span>
}

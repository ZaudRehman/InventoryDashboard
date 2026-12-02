import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { queryClient } from '../lib/queryClient'
import type { Profile, UserRole } from '../types/database'

export type AuthStatus =
  | 'loading'
  | 'unauthenticated'
  | 'pending'
  | 'disabled'
  | 'active'
  | 'error'

interface AuthContextValue {
  status: AuthStatus
  session: Session | null
  user: User | null
  profile: Profile | null
  role: UserRole | null
  refreshProfile: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [initializing, setInitializing] = useState(true)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profileLoading, setProfileLoading] = useState(false)
  const [profileError, setProfileError] = useState(false)

  useEffect(() => {
    let mounted = true

    void supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return
      setSession(data.session)
      setInitializing(false)
    })

    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return
      setSession(nextSession)
      setInitializing(false)
      if (!nextSession) {
        setProfile(null)
        setProfileLoading(false)
        setProfileError(false)
      }
    })

    return () => {
      mounted = false
      data.subscription.unsubscribe()
    }
  }, [])

  const loadProfile = useCallback(async (id: string, isCurrent: () => boolean) => {
    setProfileLoading(true)
    setProfileError(false)

    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', id)
      .maybeSingle()

    if (!isCurrent()) return
    setProfile(error ? null : (data ?? null))
    setProfileError(Boolean(error) || data === null)
    setProfileLoading(false)
  }, [])

  const userId = session?.user.id ?? null

  useEffect(() => {
    let current = true
    if (!userId) {
      setProfile(null)
      setProfileLoading(false)
      setProfileError(false)
      return () => {
        current = false
      }
    }
    void loadProfile(userId, () => current)
    return () => {
      current = false
    }
  }, [userId, loadProfile])

  const refreshProfile = useCallback(async () => {
    if (userId) await loadProfile(userId, () => true)
  }, [userId, loadProfile])

  const signOut = useCallback(async () => {
    const { error } = await supabase.auth.signOut()
    if (error) throw error
    queryClient.clear()
  }, [])

  const status: AuthStatus = initializing
    ? 'loading'
    : !session
      ? 'unauthenticated'
      : profileError
        ? 'error'
        : profileLoading || profile === null
          ? 'loading'
          : profile.is_active && !profile.disabled_at
            ? 'active'
            : profile.disabled_at
              ? 'disabled'
              : 'pending'

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      session,
      user: (session?.user as User | undefined) ?? null,
      profile,
      role: profile?.is_active ? profile.role : null,
      refreshProfile,
      signOut,
    }),
    [status, session, profile, refreshProfile, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider')
  return context
}

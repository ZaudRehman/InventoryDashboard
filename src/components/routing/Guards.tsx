import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth'
import { nextParam, sanitizeNext } from '../../lib/auth/redirect'
import type { Role } from '../../lib/auth/permissions'
import { AccountDisabled, AccountError, FullPageLoader } from './StatePages'

export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  const location = useLocation()

  if (status === 'loading') return <FullPageLoader />
  if (status === 'error') return <AccountError />
  if (status === 'disabled') return <AccountDisabled />
  if (status === 'unauthenticated') {
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  if (status === 'pending') return <Navigate to="/pending-approval" replace />
  return <>{children}</>
}

export function RequireSession({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  const location = useLocation()

  if (status === 'loading') return <FullPageLoader />
  if (status === 'error') return <AccountError />
  if (status === 'disabled') return <AccountDisabled />
  if (status === 'unauthenticated') {
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  return <>{children}</>
}

export function PublicOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  const location = useLocation()

  if (status === 'loading') return <FullPageLoader />
  if (status === 'error') return <AccountError />
  if (status === 'disabled') return <AccountDisabled />
  if (status === 'pending') return <Navigate to="/pending-approval" replace />
  if (status === 'active') {
    return <Navigate to={sanitizeNext(nextParam(location.search))} replace />
  }
  return <>{children}</>
}

export function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { role, status } = useAuth()
  if (status !== 'active') return null // RequireAuth already handles this
  return roles.includes(role as Role) ? <>{children}</> : <Navigate to="/access-denied" replace />
}

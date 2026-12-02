import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert } from '../components/ui/Alert'
import { Spinner } from '../components/ui/Spinner'
import { useI18n } from '../lib/i18n'
import { supabase } from '../lib/supabase'

type CallbackState = 'working' | 'error'

export function AuthCallbackPage() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const started = useRef(false)
  const [state, setState] = useState<CallbackState>('working')

  useEffect(() => {
    // React StrictMode mounts effects twice in development; a code can only be
    // exchanged once, so guard against the second invocation.
    if (started.current) return
    started.current = true

    async function exchange() {
      const params = new URLSearchParams(location.search)
      const providerError = params.get('error')
      const code = params.get('code')
      const type = params.get('type')

      if (providerError || !code) {
        setState('error')
        return
      }

      try {
        const { error } = await supabase.auth.exchangeCodeForSession(code)
        if (error) {
          setState('error')
          return
        }
        // Remove the one-time code from history so it cannot be replayed.
        window.history.replaceState(null, '', window.location.pathname)
        navigate(type === 'recovery' ? '/update-password' : '/', { replace: true })
      } catch {
        setState('error')
      }
    }

    void exchange()
  }, [location.search, navigate])

  return (
    <AuthLayout title={t(state === 'working' ? 'auth.callback.working' : 'auth.callback.invalidLink')}>
      {state === 'working' ? (
        <div role="status" className="flex items-center gap-3 text-sm text-[var(--muted)]">
          <Spinner />
          <span>{t('auth.callback.working')}</span>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Alert tone="error">{t('auth.callback.error')}</Alert>
          <Link
            to="/login"
            className="text-center text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]"
          >
            {t('auth.login.submit')}
          </Link>
        </div>
      )}
    </AuthLayout>
  )
}

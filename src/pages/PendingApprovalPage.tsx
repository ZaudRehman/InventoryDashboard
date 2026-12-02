import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { useI18n } from '../lib/i18n'

export function PendingApprovalPage() {
  const { t } = useI18n()
  const { status, profile, refreshProfile, signOut } = useAuth()
  const { showToast } = useToast()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [cooldown, setCooldown] = useState(0)

  useEffect(() => {
    if (status === 'active') navigate('/', { replace: true })
  }, [status, navigate])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setTimeout(() => setCooldown(cooldown - 1), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])

  async function checkStatus() {
    if (busy || cooldown > 0) return
    setBusy(true)
    try {
      await refreshProfile()
      showToast(t('auth.pending.refreshed'), 'info')
      setCooldown(10)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('auth.pending.title')}>
      <div className="flex flex-col gap-4">
        <Alert tone="info">{t('auth.pending.body')}</Alert>

        {profile?.email ? (
          <p dir="ltr" className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--ink-2)] bg-[var(--surface-2)] text-[var(--ink-2)]">
            {t('auth.pending.signedInAs', { email: profile.email })}
          </p>
        ) : null}

        <Button onClick={() => void checkStatus()} disabled={busy || cooldown > 0} loading={busy}>
          {cooldown > 0 ? t('common.refresh') : t('auth.pending.refresh')}
        </Button>
        <Button variant="secondary" onClick={() => void signOut()} disabled={busy}>
          {t('common.signOut')}
        </Button>
        <p className="text-center text-xs text-[var(--faint)]">
          {t('auth.pending.contactAdmin')}
        </p>
      </div>
    </AuthLayout>
  )
}

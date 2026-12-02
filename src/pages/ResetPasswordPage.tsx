import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { TextField } from '../components/ui/TextField'
import { authErrorKey } from '../lib/auth/errors'
import { resetPasswordSchema, validate } from '../lib/auth/validation'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { supabase } from '../lib/supabase'

export function ResetPasswordPage() {
  const { t } = useI18n()
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [formError, setFormError] = useState<TranslationKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setFormError(null)

    const result = validate(resetPasswordSchema, { email })
    if (!result.ok) {
      setError(result.errors.email ?? null)
      return
    }
    setError(null)
    setBusy(true)

    try {
      const { error: apiError } = await supabase.auth.resetPasswordForEmail(
        result.data.email.toLowerCase(),
        {
          redirectTo: `${window.location.origin}/auth/callback?type=recovery`,
        },
      )
      if (apiError) {
        setFormError(authErrorKey(apiError))
        return
      }
      // Always show the same message: never reveal whether an account exists.
      setSent(true)
    } catch (apiError) {
      setFormError(authErrorKey(apiError))
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <AuthLayout title={t('auth.reset.sentTitle')}>
        <div className="flex flex-col gap-4">
          <Alert tone="success">{t('auth.reset.sentBody')}</Alert>
          <Link
            to="/login"
            className="text-center text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]"
          >
            {t('auth.reset.backToLogin')}
          </Link>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title={t('auth.reset.title')} subtitle={t('auth.reset.subtitle')}>
      <form onSubmit={(event) => void onSubmit(event)} noValidate className="flex flex-col gap-4">
        {formError ? <Alert tone="error">{t(formError)}</Alert> : null}
        <TextField
          label="common.email"
          type="email"
          dir="ltr"
          inputMode="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={error}
          disabled={busy}
          required
        />
        <Button type="submit" loading={busy} className="w-full">
          {t('auth.reset.submit')}
        </Button>
        <Link
          to="/login"
          className="text-center text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]"
        >
          {t('auth.reset.backToLogin')}
        </Link>
      </form>
    </AuthLayout>
  )
}

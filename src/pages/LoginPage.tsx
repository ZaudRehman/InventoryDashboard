import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { PasswordField } from '../components/ui/PasswordField'
import { TextField } from '../components/ui/TextField'
import { useAuth } from '../hooks/useAuth'
import { authErrorKey } from '../lib/auth/errors'
import { loginBackoff } from '../lib/auth/rateLimit'
import { nextParam, sanitizeNext } from '../lib/auth/redirect'
import { loginSchema, validate, type ValidationErrors } from '../lib/auth/validation'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { supabase } from '../lib/supabase'

type Values = { email: string; password: string }

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function LoginPage() {
  const { t } = useI18n()
  const { status } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const emailRef = useRef<HTMLInputElement>(null)

  const [values, setValues] = useState<Values>({ email: '', password: '' })
  const [errors, setErrors] = useState<ValidationErrors<Values>>({})
  const [formError, setFormError] = useState<TranslationKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [redirectTo, setRedirectTo] = useState<string | null>(null)

  const next = sanitizeNext(nextParam(location.search))

  // Navigate only after the auth provider has committed the new session,
  // otherwise the route guard would bounce us back to /login.
  useEffect(() => {
    if (status === 'active' && redirectTo) navigate(redirectTo, { replace: true })
  }, [status, redirectTo, navigate])

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setFormError(null)

    const result = validate(loginSchema, values)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setBusy(true)

    try {
      const delay = loginBackoff.delayMs()
      if (delay > 0) await sleep(delay)

      const { error } = await supabase.auth.signInWithPassword({
        email: result.data.email.toLowerCase(),
        password: result.data.password,
      })

      if (error) {
        loginBackoff.recordFailure()
        setFormError(authErrorKey(error))
        return
      }

      loginBackoff.clear()
      setRedirectTo(next)
    } catch (error) {
      loginBackoff.recordFailure()
      setFormError(authErrorKey(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('auth.login.title')} subtitle={t('auth.login.subtitle')}>
      <form onSubmit={(event) => void onSubmit(event)} noValidate className="flex flex-col gap-4">
        {formError ? <Alert tone="error">{t(formError)}</Alert> : null}

        <TextField
          ref={emailRef}
          label="common.email"
          type="email"
          dir="ltr"
          inputMode="email"
          autoComplete="email"
          value={values.email}
          onChange={(event) => setValues((v) => ({ ...v, email: event.target.value }))}
          error={errors.email ?? null}
          disabled={busy}
          required
        />

        <PasswordField
          label="common.password"
          autoCompleteValue="current-password"
          value={values.password}
          onChange={(event) => setValues((v) => ({ ...v, password: event.target.value }))}
          error={errors.password ?? null}
          disabled={busy}
          required
        />

        <div className="flex justify-end">
          <Link
            to="/reset-password"
            className="text-sm font-medium text-[var(--accent)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] text-[var(--accent)]"
          >
            {t('auth.login.forgotLink')}
          </Link>
        </div>

        <Button type="submit" loading={busy} className="w-full">
          {t('auth.login.submit')}
        </Button>

        <p className="text-center text-sm text-[var(--muted)]">
          {t('auth.login.noAccount')}{' '}
          <Link
            to="/signup"
            className="font-semibold text-[var(--accent)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] text-[var(--accent)]"
          >
            {t('auth.login.signUpLink')}
          </Link>
        </p>
      </form>
    </AuthLayout>
  )
}

import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { PasswordField } from '../components/ui/PasswordField'
import { TextField } from '../components/ui/TextField'
import { useAuth } from '../hooks/useAuth'
import { authErrorKey } from '../lib/auth/errors'
import { signUpSchema, validate, type ValidationErrors } from '../lib/auth/validation'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { supabase } from '../lib/supabase'

type Values = {
  fullName: string
  email: string
  password: string
  confirmPassword: string
}

const EMPTY: Values = { fullName: '', email: '', password: '', confirmPassword: '' }

export function SignUpPage() {
  const { t } = useI18n()
  const { status } = useAuth()
  const navigate = useNavigate()

  const [values, setValues] = useState<Values>(EMPTY)
  const [errors, setErrors] = useState<ValidationErrors<Values>>({})
  const [formError, setFormError] = useState<TranslationKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [cooldown, setCooldown] = useState(0)
  const [redirectAfterSignIn, setRedirectAfterSignIn] = useState(false)

  useEffect(() => {
    if (status === 'active' && redirectAfterSignIn) navigate('/', { replace: true })
  }, [status, redirectAfterSignIn, navigate])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setTimeout(() => setCooldown(cooldown - 1), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])

  function field(key: keyof Values, value: string) {
    setValues((current) => ({ ...current, [key]: value }))
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setFormError(null)

    const result = validate(signUpSchema, values)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setBusy(true)

    try {
      const { data, error } = await supabase.auth.signUp({
        email: result.data.email.toLowerCase(),
        password: result.data.password,
        options: {
          data: { full_name: result.data.fullName },
          emailRedirectTo: `${window.location.origin}/auth/callback?type=signup`,
        },
      })

      if (error) {
        setFormError(authErrorKey(error))
        return
      }

      if (data.session) {
        // Confirmation is disabled on this project: the inactive profile gate
        // still keeps the new account isolated until an admin approves it.
        setRedirectAfterSignIn(true)
        return
      }

      setSentTo(result.data.email.toLowerCase())
      setCooldown(60)
    } catch (error) {
      setFormError(authErrorKey(error))
    } finally {
      setBusy(false)
    }
  }

  async function resend() {
    if (!sentTo || cooldown > 0 || busy) return
    setBusy(true)
    setFormError(null)
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: sentTo,
        options: { emailRedirectTo: `${window.location.origin}/auth/callback?type=signup` },
      })
      if (error) setFormError(authErrorKey(error))
      else setCooldown(60)
    } catch (error) {
      setFormError(authErrorKey(error))
    } finally {
      setBusy(false)
    }
  }

  if (sentTo) {
    return (
      <AuthLayout title={t('auth.signup.checkEmail.title')}>
        <div className="flex flex-col gap-4">
          <Alert tone="success">
            {t('auth.signup.checkEmail.body', { email: sentTo })}
          </Alert>
          {formError ? <Alert tone="error">{t(formError)}</Alert> : null}
          <Button variant="secondary" onClick={() => void resend()} disabled={busy || cooldown > 0}>
            {cooldown > 0
              ? t('auth.signup.checkEmail.cooldown', { seconds: cooldown })
              : t('auth.signup.checkEmail.resend')}
          </Button>
          <Link
            to="/login"
            className="text-center text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]"
          >
            {t('auth.signup.loginLink')}
          </Link>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title={t('auth.signup.title')} subtitle={t('auth.signup.subtitle')}>
      <form onSubmit={(event) => void onSubmit(event)} noValidate className="flex flex-col gap-4">
        {formError ? <Alert tone="error">{t(formError)}</Alert> : null}

        <TextField
          label="common.fullName"
          autoComplete="name"
          value={values.fullName}
          onChange={(event) => field('fullName', event.target.value)}
          error={errors.fullName ?? null}
          disabled={busy}
          required
        />
        <TextField
          label="common.email"
          type="email"
          dir="ltr"
          inputMode="email"
          autoComplete="email"
          value={values.email}
          onChange={(event) => field('email', event.target.value)}
          error={errors.email ?? null}
          disabled={busy}
          required
        />
        <PasswordField
          label="common.password"
          autoCompleteValue="new-password"
          value={values.password}
          onChange={(event) => field('password', event.target.value)}
          error={errors.password ?? null}
          disabled={busy}
          required
        />
        <PasswordField
          label="common.confirmPassword"
          autoCompleteValue="new-password"
          value={values.confirmPassword}
          onChange={(event) => field('confirmPassword', event.target.value)}
          error={errors.confirmPassword ?? null}
          disabled={busy}
          required
        />

        <Button type="submit" loading={busy} className="w-full">
          {t('auth.signup.submit')}
        </Button>

        <p className="text-center text-sm text-[var(--muted)]">
          {t('auth.signup.haveAccount')}{' '}
          <Link
            to="/login"
            className="font-semibold text-[var(--accent)] hover:underline text-[var(--accent)]"
          >
            {t('auth.signup.loginLink')}
          </Link>
        </p>
      </form>
    </AuthLayout>
  )
}

import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { AuthLayout } from '../components/auth/AuthLayout'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { PasswordField } from '../components/ui/PasswordField'
import { authErrorKey } from '../lib/auth/errors'
import { updatePasswordSchema, validate, type ValidationErrors } from '../lib/auth/validation'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { supabase } from '../lib/supabase'

type Values = { password: string; confirmPassword: string }

export function UpdatePasswordPage() {
  const { t } = useI18n()
  const [values, setValues] = useState<Values>({ password: '', confirmPassword: '' })
  const [errors, setErrors] = useState<ValidationErrors<Values>>({})
  const [formError, setFormError] = useState<TranslationKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setFormError(null)

    const result = validate(updatePasswordSchema, values)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setBusy(true)

    try {
      const { error } = await supabase.auth.updateUser({ password: result.data.password })
      if (error) {
        setFormError(authErrorKey(error))
        return
      }
      setValues({ password: '', confirmPassword: '' })
      setDone(true)
    } catch (error) {
      setFormError(authErrorKey(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('auth.updatePassword.title')} subtitle={t('auth.updatePassword.subtitle')}>
      <div className="flex flex-col gap-4">
        {done ? <Alert tone="success">{t('auth.updatePassword.success')}</Alert> : null}
        {formError ? <Alert tone="error">{t(formError)}</Alert> : null}

        <form onSubmit={(event) => void onSubmit(event)} noValidate className="flex flex-col gap-4">
          <PasswordField
            label="common.password"
            autoCompleteValue="new-password"
            value={values.password}
            onChange={(event) => setValues((v) => ({ ...v, password: event.target.value }))}
            error={errors.password ?? null}
            disabled={busy}
            required
          />
          <PasswordField
            label="common.confirmPassword"
            autoCompleteValue="new-password"
            value={values.confirmPassword}
            onChange={(event) => setValues((v) => ({ ...v, confirmPassword: event.target.value }))}
            error={errors.confirmPassword ?? null}
            disabled={busy}
            required
          />
          <Button type="submit" loading={busy} className="w-full">
            {t('auth.updatePassword.submit')}
          </Button>
        </form>

        {done ? (
          <Link
            to="/"
            className="text-center text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]"
          >
            {t('auth.updatePassword.goHome')}
          </Link>
        ) : null}
      </div>
    </AuthLayout>
  )
}

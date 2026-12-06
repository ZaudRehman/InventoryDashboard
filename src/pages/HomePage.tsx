import { useEffect, useState, type FormEvent } from 'react'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { PageHeader } from '../components/layout/PageHeader'
import { CompanySettingsCard } from '../components/settings/CompanySettingsCard'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission, permissionsFor } from '../lib/auth/permissions'
import { profileNameSchema, validate } from '../lib/auth/validation'
import { useI18n } from '../lib/i18n'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { TranslationKey } from '../lib/i18n'

export function HomePage() {
  const { t, language } = useI18n()
  const { profile, role, user, refreshProfile } = useAuth()
  const { showToast } = useToast()

  const [name, setName] = useState(profile?.full_name ?? '')
  const [nameError, setNameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)

  useEffect(() => {
    setName(profile?.full_name ?? '')
  }, [profile?.full_name])

  const permissions = permissionsFor(role)

  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    setSaveError(false)

    const result = validate(profileNameSchema, { fullName: name })
    if (!result.ok) {
      setNameError(result.errors.fullName ?? null)
      return
    }
    setNameError(null)
    setSaving(true)

    try {
      const { error } = await supabase.rpc('update_my_profile', {
        p_full_name: result.data.fullName,
      })
      if (error) {
        setSaveError(true)
        return
      }
      await refreshProfile()
      showToast(t('toast.profileUpdated'), 'success')
    } catch {
      setSaveError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        index="06"
        eyebrow="Account"
        title={t('home.title')}
        subtitle={t('home.subtitle')}
      />

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="text-lg font-semibold text-[var(--ink)]">
            {t('home.accountCard')}
          </h2>

          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[var(--faint)]">{t('common.role')}</dt>
              <dd>
                <Badge tone="info">
                  {role ? t(`roles.${role}` as TranslationKey) : '-'}
                </Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-[var(--faint)]">{t('common.email')}</dt>
              <dd dir="ltr" className="truncate font-medium text-[var(--ink)]">
                {profile?.email}
              </dd>
            </div>
            {user?.email_confirmed_at ? (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--faint)]">{t('home.emailVerified')}</dt>
                <dd>
                  <Badge tone="success">✓</Badge>
                </dd>
              </div>
            ) : null}
            {profile ? (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-[var(--faint)]">{t('common.createdAt')}</dt>
                <dd className="font-medium text-[var(--ink)]">
                  {formatDate(profile.created_at, language)}
                </dd>
              </div>
            ) : null}
          </dl>

          <form onSubmit={(event) => void saveName(event)} noValidate className="mt-6 border-t border-[var(--line)] pt-5 border-[var(--line)]">
            <TextField
              label="common.fullName"
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              error={nameError}
              disabled={saving}
            />
            {saveError ? (
              <div className="mt-2">
                <Alert tone="error">{t('auth.error.generic')}</Alert>
              </div>
            ) : null}
            <Button type="submit" loading={saving} disabled={name === (profile?.full_name ?? '')} className="mt-3">
              {t('common.save')}
            </Button>
          </form>
        </Card>

        <Card>
          <h2 className="text-lg font-semibold text-[var(--ink)]">
            {t('home.accessCard')}
          </h2>
          <p className="mt-1 text-sm text-[var(--faint)]">{t('home.permissions')}</p>

          {permissions.length === 0 ? (
            <p className="mt-4 text-sm text-[var(--muted)]">{t('home.noPermissions')}</p>
          ) : (
            <ul className="mt-4 flex flex-wrap gap-2">
              {permissions.map((permission) => (
                <li key={permission}>
                  <Badge tone={hasPermission(role, permission) ? 'success' : 'neutral'}>
                    {permission}
                  </Badge>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-6 flex flex-wrap gap-2 border-t border-[var(--line)] pt-5 border-[var(--line)]">
            {hasPermission(role, 'users.read') ? (
              <ButtonLink to="/users">{t('home.manageUsers')}</ButtonLink>
            ) : null}
            <ButtonLink to="/update-password" variant="secondary">
              {t('home.updatePassword')}
            </ButtonLink>
          </div>
        </Card>
      </div>

      {hasPermission(role, 'settings.write') ? <CompanySettingsCard /> : null}
    </div>
  )
}

import { useI18n } from '../../lib/i18n'
import { env } from '../../lib/env'
import { useAuth } from '../../hooks/useAuth'
import { Button } from '../ui/Button'
import { ButtonLink } from '../ui/ButtonLink'
import { Spinner } from '../ui/Spinner'
import { Card } from '../ui/Card'

export function FullPageLoader() {
  const { t } = useI18n()
  return (
    <div role="status" className="flex min-h-dvh flex-col items-center justify-center gap-3">
      <Spinner className="h-7 w-7 text-[var(--accent)]" />
      <span className="sr-only">{t('common.loading')}</span>
      <p className="text-sm text-[var(--faint)]">{t('common.loading')}</p>
    </div>
  )
}

export function ConfigurationError() {
  const { t } = useI18n()
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--page)] p-4 bg-[var(--page)]">
      <Card className="max-w-xl border border-[var(--line)] p-7">
        <h1 className="text-xl font-semibold text-[var(--ink)]">
          {t('config.title')}
        </h1>
        <p className="mt-3 text-sm text-[var(--muted)]">{t('config.body')}</p>
        {env.problem ? (
          <p className="mt-3 rounded-lg bg-[var(--warn-soft)] p-3 text-xs text-[var(--warn)] bg-[var(--warn-soft)] text-[var(--warn)]">
            {t('config.problem', { problem: env.problem })}
          </p>
        ) : null}
      </Card>
    </main>
  )
}

export function AccountError() {
  const { t } = useI18n()
  const { signOut } = useAuth()
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--page)] p-4 bg-[var(--page)]">
      <Card className="max-w-md border border-[var(--line)] p-7 text-center">
        <h1 className="text-xl font-semibold text-[var(--ink)]">
          {t('auth.error.title')}
        </h1>
        <p className="mt-3 text-sm text-[var(--muted)]">{t('auth.error.body')}</p>
        <div className="mt-6 flex justify-center gap-2">
          <Button onClick={() => void signOut()}>{t('common.signOut')}</Button>
        </div>
      </Card>
    </main>
  )
}

export function AccountDisabled() {
  const { t } = useI18n()
  const { signOut } = useAuth()
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--page)] p-4 bg-[var(--page)]">
      <Card className="max-w-md border border-[var(--line)] p-7 text-center">
        <h1 className="text-xl font-semibold text-[var(--ink)]">
          {t('auth.disabled.title')}
        </h1>
        <p className="mt-3 text-sm text-[var(--muted)]">{t('auth.disabled.body')}</p>
        <div className="mt-6 flex justify-center">
          <Button onClick={() => void signOut()}>{t('common.signOut')}</Button>
        </div>
      </Card>
    </main>
  )
}

export function SimpleStatePage({
  titleKey,
  bodyKey,
  linkKey,
}: {
  titleKey: 'accessDenied.title' | 'notFound.title'
  bodyKey: 'accessDenied.body' | 'notFound.body'
  linkKey: 'accessDenied.home' | 'notFound.home'
}) {
  const { t } = useI18n()
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--page)] p-4 bg-[var(--page)]">
      <Card className="max-w-md border border-[var(--line)] p-7 text-center">
        <h1 className="text-xl font-semibold text-[var(--ink)]">{t(titleKey)}</h1>
        <p className="mt-3 text-sm text-[var(--muted)]">{t(bodyKey)}</p>
        <div className="mt-6 flex justify-center">
          <ButtonLink to="/">{t(linkKey)}</ButtonLink>
        </div>
      </Card>
    </main>
  )
}

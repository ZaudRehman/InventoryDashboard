import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useI18n } from '../../lib/i18n'
import { useTheme } from '../../lib/theme'
import { Card } from '../ui/Card'

export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle?: string
  children: ReactNode
}) {
  const { t, language, setLanguage } = useI18n()
  const { theme, toggleTheme } = useTheme()

  return (
    <main className="relative flex min-h-dvh items-center justify-center bg-[var(--page)] p-4 bg-[var(--page)]">
      <div className="absolute inset-inline-end-4 top-4 flex items-center gap-2">
        <div className="flex rounded-lg border border-[var(--line)] bg-[var(--surface)] p-0.5 border-[var(--line-strong)] bg-[var(--surface)]">
          {(['en', 'ar'] as const).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setLanguage(option)}
              aria-pressed={language === option}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${ language === option ? 'bg-[var(--accent)] text-[var(--page)]' : 'text-[var(--muted)] hover:bg-[var(--surface-2)] text-[var(--muted)] dark:hover:bg-[var(--surface-2)]' }`}
            >
              {option === 'en' ? 'EN' : 'ع'}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={t(theme === 'dark' ? 'common.themeLight' : 'common.themeDark')}
          className="min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--muted)] hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] border-[var(--line-strong)] bg-[var(--surface)] text-[var(--muted)] dark:hover:bg-[var(--surface-2)]"
        >
          {theme === 'dark' ? '☀' : '☾'}
        </button>
      </div>

      <Card className="w-full max-w-md border border-[var(--line)] p-7">
        <Link to="/" className="flex items-center gap-2 no-underline">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--page)]">
            ID
          </span>
          <span className="font-semibold text-[var(--ink)]">{t('app.name')}</span>
        </Link>
        <h1 className="mt-6 text-2xl font-bold tracking-tight text-[var(--ink)]">
          {title}
        </h1>
        {subtitle ? (
          <p className="mt-1.5 text-sm text-[var(--muted)]">{subtitle}</p>
        ) : null}
        <div className="mt-6">{children}</div>
      </Card>
    </main>
  )
}

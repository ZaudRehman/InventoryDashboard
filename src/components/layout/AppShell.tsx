import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth'
import { hasPermission } from '../../lib/auth/permissions'
import { useI18n } from '../../lib/i18n'
import { useTheme } from '../../lib/theme'
import { cn, initials } from '../../lib/utils'
import { Button } from '../ui/Button'
import { useToast } from '../ui/ToastProvider'

export function AppShell() {
  const { t, language, setLanguage } = useI18n()
  const { theme, toggleTheme } = useTheme()
  const { profile, role, signOut } = useAuth()
  const { showToast } = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const [signingOut, setSigningOut] = useState(false)

  const navigation = [
    { to: '/', label: t('nav.inventory'), exact: true },
    { to: '/analytics', label: t('analytics.title'), exact: false },
    { to: '/products', label: t('products.title'), exact: false },
    ...(hasPermission(role, 'documents.view')
      ? [
          { to: '/invoices', label: t('invoice.title'), exact: false },
          { to: '/quotations', label: t('quotation.title'), exact: false },
        ]
      : []),
    { to: '/account', label: t('nav.account'), exact: true },
    ...(role === 'admin' ? [{ to: '/users', label: t('nav.users'), exact: false }] : []),
  ]

  async function handleSignOut() {
    setSigningOut(true)
    try {
      await signOut()
      navigate('/login', { replace: true })
    } catch {
      showToast(t('toast.actionFailed'), 'error')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <div className="min-h-dvh bg-[var(--page)]">
      <header className="border-b border-[var(--line)] bg-[var(--surface)] border-[var(--line)] bg-[var(--surface)]">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-3 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--page)]">
              ID
            </span>
            <div className="leading-tight">
              <p className="text-sm font-semibold text-[var(--ink)]">{t('app.name')}</p>
              <p className="text-xs text-[var(--faint)]">{t('app.tagline')}</p>
            </div>
          </div>

          <nav aria-label="Main" className="order-3 w-full sm:order-none sm:ms-6 sm:w-auto">
            <ul className="flex gap-1 overflow-x-auto">
              {navigation.map((item) => {
                const active = item.exact
                  ? location.pathname === item.to
                  : location.pathname.startsWith(item.to)
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'block whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--muted)] hover:bg-[var(--surface-2)] text-[var(--muted)] dark:hover:bg-[var(--surface-2)]',
                      )}
                    >
                      {item.label}
                    </NavLink>
                  </li>
                )
              })}
            </ul>
          </nav>

          <div className="ms-auto flex items-center gap-2">
            <div className="hidden rounded-lg border border-[var(--line)] bg-[var(--surface)] p-0.5 sm:flex border-[var(--line-strong)] bg-[var(--surface)]">
              {(['en', 'ar'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setLanguage(option)}
                  aria-pressed={language === option}
                  className={cn(
                    'rounded-md px-2 py-1 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
                    language === option
                      ? 'bg-[var(--accent)] text-[var(--page)]'
                      : 'text-[var(--muted)] text-[var(--muted)]',
                  )}
                >
                  {option === 'en' ? 'EN' : 'ع'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={t(theme === 'dark' ? 'common.themeLight' : 'common.themeDark')}
              className="min-h-9 rounded-lg border border-[var(--line)] px-2.5 text-sm hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] border-[var(--line-strong)] dark:hover:bg-[var(--surface-2)]"
            >
              {theme === 'dark' ? '☀' : '☾'}
            </button>

            <div className="hidden items-center gap-2 rounded-lg border border-[var(--line)] px-2 py-1 md:flex border-[var(--line-strong)]">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--ink)] text-xs font-bold text-[var(--page)] bg-[var(--surface-2)] text-[var(--ink)]">
                {initials(profile?.full_name, profile?.email ?? '')}
              </span>
              <span className="max-w-40 truncate text-xs text-[var(--ink-2)]">
                {profile?.full_name || profile?.email}
              </span>
            </div>

            <Button variant="ghost" onClick={() => void handleSignOut()} loading={signingOut}>
              {t('common.signOut')}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  )
}

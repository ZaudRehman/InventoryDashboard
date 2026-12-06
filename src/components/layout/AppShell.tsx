import { useEffect, useState } from 'react'
import {
  BarChart3,
  ChevronsLeft,
  ChevronsRight,
  ClipboardList,
  FileText,
  Languages,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Sun,
  Table2,
  User,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth'
import { hasPermission } from '../../lib/auth/permissions'
import { useI18n } from '../../lib/i18n'
import { useTheme } from '../../lib/theme'
import { cn, initials } from '../../lib/utils'
import { Button } from '../ui/Button'
import { useToast } from '../ui/ToastProvider'

type NavItem = { to: string; label: string; icon: LucideIcon; exact: boolean; group: string }

export function AppShell() {
  const { t, language, setLanguage } = useI18n()
  const { theme, toggleTheme } = useTheme()
  const { profile, role, signOut } = useAuth()
  const { showToast } = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const [signingOut, setSigningOut] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('stock-dashboard:sidebar-collapsed') === 'true')
    } catch {
      setCollapsed(false)
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('stock-dashboard:sidebar-collapsed', String(collapsed))
    } catch {
      // Storage may be unavailable; the in-memory choice still applies.
    }
  }, [collapsed])

  const navigation: NavItem[] = [
    { to: '/', label: t('nav.inventory'), icon: LayoutDashboard, exact: true, group: 'Overview' },
    { to: '/analytics', label: t('analytics.title'), icon: BarChart3, exact: false, group: 'Overview' },
    { to: '/products', label: t('products.title'), icon: Package, exact: true, group: 'Catalogue' },
    ...(hasPermission(role, 'products.write')
      ? [{ to: '/products/manage', label: t('grid.nav'), icon: Table2, exact: false, group: 'Catalogue' }]
      : []),
    ...(hasPermission(role, 'documents.view')
      ? [
          { to: '/invoices', label: t('invoice.title'), icon: FileText, exact: false, group: 'Documents' },
          { to: '/quotations', label: t('quotation.title'), icon: ClipboardList, exact: false, group: 'Documents' },
        ]
      : []),
    { to: '/account', label: t('nav.account'), icon: User, exact: true, group: 'Account' },
    ...(role === 'admin'
      ? [{ to: '/users', label: t('nav.users'), icon: Users, exact: false, group: 'Account' }]
      : []),
  ]

  const isActive = (item: NavItem) =>
    item.exact ? location.pathname === item.to : location.pathname.startsWith(item.to)

  const current = navigation.find(isActive)
  const groups = [...new Set(navigation.map((item) => item.group))]

  const expandLabel = t('nav.expand')
  const collapseLabel = t('nav.collapse')

  const railToggle = (
    <button
      type="button"
      onClick={() => setCollapsed(true)}
      aria-label={collapseLabel}
      title={collapseLabel}
      aria-expanded
      aria-controls="main-navigation"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm border border-[var(--line)] text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-[var(--ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
    >
      <ChevronsLeft size={16} />
    </button>
  )

  const logoExpand = (
    <button
      type="button"
      onClick={() => setCollapsed(false)}
      aria-label={expandLabel}
      title={expandLabel}
      aria-expanded={false}
      aria-controls="main-navigation"
      className="group/logo relative flex h-9 w-9 shrink-0 items-center justify-center rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] hover:bg-[var(--surface-2)]"
    >
      <img
        src="/favicon.svg"
        alt=""
        aria-hidden="true"
        className="absolute inset-0 h-full w-full object-contain transition-opacity duration-150 group-hover/logo:opacity-0 group-focus-visible/logo:opacity-0"
      />
      <ChevronsRight
        size={18}
        className="relative text-[var(--ink)] opacity-0 transition-opacity duration-150 group-hover/logo:opacity-100 group-focus-visible/logo:opacity-100"
      />
    </button>
  )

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

  const navList = (items: NavItem[], compact = false, onNavigate?: (to: string) => void) => (
    <ul className="space-y-0.5">
      {items.map((item, index) => {
        const active = isActive(item)
        const Icon = item.icon
        return (
          <li key={item.to}>
            <NavLink
              to={item.to}
              onClick={() => onNavigate?.(item.to)}
              aria-current={active ? 'page' : undefined}
              aria-label={compact ? item.label : undefined}
              title={compact ? item.label : undefined}
              className={cn(
                'group flex min-h-11 items-center rounded-sm text-[13px] transition-colors duration-150',
                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
                compact ? 'justify-center px-0' : 'gap-3 px-3',
                active
                  ? 'bg-[var(--accent)] text-[var(--page)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]',
              )}
            >
              <Icon size={16} strokeWidth={1.6} aria-hidden="true" className="shrink-0" />
              {compact ? null : (
                <>
                  <span className="flex-1">{item.label}</span>
                  <span
                    className={cn(
                      'num text-[10px]',
                      active ? 'text-[var(--page)]/60' : 'text-[var(--faint)]',
                    )}
                  >
                    {String(index + 1).padStart(2, '0')}
                  </span>
                </>
              )}
            </NavLink>
          </li>
        )
      })}
    </ul>
  )

  return (
    <div className="min-h-dvh bg-[var(--page)]">
      {/* Desktop rail */}
      <aside
        className={cn(
          'fixed inset-y-0 start-0 z-30 hidden flex-col border-e border-[var(--line)] bg-[var(--surface)] transition-[width] duration-200 lg:flex',
          collapsed ? 'w-16' : 'w-60',
        )}
      >
        <div
          className={cn(
            'flex h-20 border-b border-[var(--line)]',
            collapsed ? 'items-center justify-center px-2' : 'items-center gap-2 px-3',
          )}
        >
          {collapsed ? (
            logoExpand
          ) : (
            <>
              <img src="/favicon.svg" alt={t('app.name')} className="h-9 w-9 shrink-0 object-contain" />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[13px] font-semibold tracking-[-0.03em]">{t('app.name')}</p>
                <p className="eyebrow">{t('app.tagline')}</p>
              </div>
              {railToggle}
            </>
          )}
        </div>

        <nav id="main-navigation" aria-label="Main" className={cn('flex-1 overflow-y-auto py-6', collapsed ? 'px-2' : 'px-3')}>
          {groups.map((group) => (
            <div key={group} className={collapsed ? 'mb-4' : 'mb-6'}>
              {collapsed ? (
                <div className="mx-auto mb-3 h-px w-8 bg-[var(--line)]" />
              ) : (
                <p className="eyebrow px-3 pb-2">{group}</p>
              )}
              {navList(navigation.filter((item) => item.group === group), collapsed)}
            </div>
          ))}
        </nav>

        <div className={cn('border-t border-[var(--line)]', collapsed ? 'p-2' : 'p-4')}>
          {collapsed ? (
            <div className="flex flex-col items-center gap-2 py-1">
              <span
                title={profile?.full_name || profile?.email || ''}
                className="flex h-8 w-8 items-center justify-center rounded-sm border border-[var(--line-strong)] font-mono text-[10px]"
              >
                {initials(profile?.full_name, profile?.email ?? '')}
              </span>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                aria-label={t('common.signOut')}
                title={t('common.signOut')}
                className="rounded-sm p-2 text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                <LogOut size={16} strokeWidth={1.6} />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3 px-2 py-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-sm border border-[var(--line-strong)] font-mono text-[10px]">
                {initials(profile?.full_name, profile?.email ?? '')}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] font-medium">{profile?.full_name || profile?.email}</p>
                <p className="eyebrow">{role ?? '-'}</p>
              </div>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                aria-label={t('common.signOut')}
                className="rounded-sm p-2 text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                <LogOut size={16} strokeWidth={1.6} />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile drawer */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={() => setDrawerOpen(false)}
            className="absolute inset-0 bg-[var(--ink)]/45 backdrop-blur-[2px]"
          />
          <div className="absolute inset-y-0 start-0 w-[82%] max-w-72 border-e border-[var(--line)] bg-[var(--surface)] p-5">
            <div className="mb-6 flex items-center justify-between">
              <p className="section-title">{t('app.name')}</p>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label={t('common.close')}
                className="rounded-sm p-2 hover:bg-[var(--surface-2)]"
              >
                <X size={18} />
              </button>
            </div>
            <nav aria-label="Mobile" className="space-y-6">
              {groups.map((group) => (
                <div key={group}>
                  <p className="eyebrow px-3 pb-2">{group}</p>
                  {navList(navigation.filter((item) => item.group === group), false, () => setDrawerOpen(false))}
                </div>
              ))}
            </nav>
          </div>
        </div>
      ) : null}

      <div className={cn('transition-[padding] duration-200', collapsed ? 'lg:ps-16' : 'lg:ps-60')}>
        <header className="sticky top-0 z-20 border-b border-[var(--line)] bg-[var(--surface)]/95 backdrop-blur-sm">
          <div className="mx-auto flex h-16 w-full max-w-[1440px] items-center gap-4 px-4 md:px-8">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label={t('common.actions')}
              className="rounded-sm p-2 text-[var(--muted)] hover:bg-[var(--surface-2)] lg:hidden"
            >
              <Menu size={20} />
            </button>

            <div className="min-w-0">
              <p className="eyebrow">{current?.group ?? 'Overview'}</p>
              <p className="truncate text-[14px] font-medium tracking-[-0.015em]">
                {current?.label ?? t('app.name')}
              </p>
            </div>

            <div className="ms-auto flex items-center gap-2">
              <div className="hidden rounded-sm border border-[var(--line)] p-0.5 sm:flex">
                {(['en', 'ar'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setLanguage(option)}
                    aria-pressed={language === option}
                    className={cn(
                      'min-h-8 rounded-sm px-2 font-mono text-[10px] uppercase tracking-wider transition-colors',
                      language === option
                        ? 'bg-[var(--accent)] text-[var(--page)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]',
                    )}
                  >
                    {option === 'en' ? <Languages size={13} className="inline" /> : 'ع'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={t(theme === 'dark' ? 'common.themeLight' : 'common.themeDark')}
                className="flex min-h-10 w-10 items-center justify-center rounded-sm border border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
              </button>

              <Button variant="ghost" onClick={() => void handleSignOut()} loading={signingOut} className="hidden sm:inline-flex">
                {t('common.signOut')}
              </Button>
            </div>
          </div>
        </header>

        <main className="app-main mx-auto w-full max-w-[1440px] px-4 py-8 md:px-8 md:py-12">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

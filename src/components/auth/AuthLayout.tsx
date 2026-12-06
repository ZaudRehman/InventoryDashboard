import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Moon, Sun } from 'lucide-react'
import { useI18n } from '../../lib/i18n'
import { useTheme } from '../../lib/theme'
import { cn } from '../../lib/utils'

export function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { t, language, setLanguage } = useI18n()
  const { theme, toggleTheme } = useTheme()

  return (
    <main className="grid min-h-dvh bg-[var(--page)] lg:grid-cols-[1fr_minmax(420px,40%)]">
      {/* Brand panel */}
      <section className="relative hidden flex-col justify-between overflow-hidden border-e border-[var(--line)] bg-[var(--surface-2)] p-12 lg:flex">
        {/* Structural grid, not decoration: a measured editorial field. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 start-1/3 w-px bg-[var(--line)]" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 start-2/3 w-px bg-[var(--line)]" />

        <div className="relative flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-sm bg-[var(--accent)] font-mono text-[11px] text-[var(--page)]">
              ID
            </span>
            <span className="font-semibold tracking-[-0.02em]">{t('app.name')}</span>
          </div>
          <p className="num text-[10px] text-[var(--faint)]">EST. 2026</p>
        </div>

        <div className="relative">
          <p className="eyebrow">01 / Operations</p>
          <h2 className="mt-6 max-w-xl text-[clamp(42px,4.6vw,68px)] font-semibold leading-[1.02] tracking-[-0.065em]">
            {language === 'ar' ? (
              <>مخزون.<br />مستندات.<br />رؤية واضحة.</>
            ) : (
              <>Stock.<br />Documents.<br />Clarity.</>
            )}
          </h2>

          <ul className="mt-10 max-w-md border-t border-[var(--line-strong)]">
            {[
              ['02', 'Live inventory'],
              ['03', 'Invoices & quotations'],
              ['04', 'Analytics'],
            ].map(([index, label]) => (
              <li key={index} className="flex items-center justify-between border-b border-[var(--line)] py-3">
                <span className="num text-[10px] text-[var(--faint)]">{index}</span>
                <span className="text-[13px] text-[var(--ink-2)]">{label}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative flex items-end justify-between">
          <div>
            <p className="eyebrow">Dammam · Saudi Arabia</p>
            <p className="mt-2 text-[12px] text-[var(--muted)]">PLATO STOCK warehouse operations</p>
          </div>
          <div aria-hidden="true" className="grid grid-cols-4 gap-1">
            {Array.from({ length: 16 }, (_, index) => (
              <span
                key={index}
                className={cn('h-1.5 w-1.5', index === 5 || index === 10 ? 'bg-[var(--ink)]' : 'bg-[var(--line-strong)]')}
              />
            ))}
          </div>
        </div>
      </section>

      {/* Form panel */}
      <section className="relative flex min-h-dvh flex-col px-5 py-8 sm:px-10 lg:px-14">
        <div className="flex items-center justify-end gap-2">
          <div className="flex rounded-sm border border-[var(--line)] p-0.5">
            {(['en', 'ar'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setLanguage(option)}
                aria-pressed={language === option}
                className={`min-h-8 rounded-sm px-2.5 font-mono text-[10px] uppercase tracking-wider ${
                  language === option
                    ? 'bg-[var(--accent)] text-[var(--page)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {option === 'en' ? 'EN' : 'ع'}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={t(theme === 'dark' ? 'common.themeLight' : 'common.themeDark')}
            className="flex min-h-10 w-10 items-center justify-center rounded-sm border border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>

        <div className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center py-12">
          <Link to="/" className="mb-10 flex items-center gap-2 lg:hidden">
            <span className="flex h-9 w-9 items-center justify-center rounded-sm bg-[var(--accent)] font-mono text-[11px] text-[var(--page)]">
              ID
            </span>
            <span className="font-semibold tracking-[-0.02em]">{t('app.name')}</span>
          </Link>

          <p className="eyebrow">Access</p>
          <h1 className="display mt-4 text-[var(--ink)]">{title}</h1>
          {subtitle ? <p className="mt-3 text-[13px] text-[var(--muted)]">{subtitle}</p> : null}

          <div className="mt-8 border-t border-[var(--line)] pt-8">{children}</div>
        </div>

        <p className="num text-center text-[10px] text-[var(--faint)]">
          {t('app.name')} · {t('app.tagline')}
        </p>
      </section>
    </main>
  )
}

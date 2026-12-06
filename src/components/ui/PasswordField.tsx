import { forwardRef, useId, useState, type InputHTMLAttributes } from 'react'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { cn } from '../../lib/utils'

export interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type'> {
  label?: TranslationKey
  error?: string | null
  autoCompleteValue?: string
}

export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(
  function PasswordField({ label = 'common.password', error, autoCompleteValue, className, ...rest }, ref) {
    const { t } = useI18n()
    const [visible, setVisible] = useState(false)
    const id = useId()
    const errorId = `${id}-error`

    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="eyebrow">{t(label)}</label>
        <div className="relative">
          <input
            ref={ref}
            id={id}
            type={visible ? 'text' : 'password'}
            autoComplete={autoCompleteValue}
            dir="ltr"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={cn(
              'min-h-11 w-full rounded-sm border bg-[var(--surface)] px-3 pe-20 text-[14px] text-[var(--ink)]',
              'placeholder:text-[var(--faint)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/15',
              error ? 'border-[var(--bad)]' : 'border-[var(--line-strong)] hover:border-[var(--muted)]',
              className,
            )}
            {...rest}
          />
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={t(visible ? 'common.hidePassword' : 'common.showPassword')}
            className="absolute end-2 top-1/2 -translate-y-1/2 rounded-sm bg-[var(--surface)] px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[var(--muted)] hover:text-[var(--ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            {visible ? 'Hide' : 'Show'}
          </button>
        </div>
        {error ? (
          <p id={errorId} className="text-[12px] text-[var(--bad)]">
            {error.startsWith('validation.') || error.startsWith('auth.error.')
              ? t(error as TranslationKey)
              : error}
          </p>
        ) : null}
      </div>
    )
  },
)

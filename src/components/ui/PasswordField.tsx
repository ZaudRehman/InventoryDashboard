import { forwardRef, useId, useState, type InputHTMLAttributes } from 'react'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { cn } from '../../lib/utils'

export interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type'> {
  label?: TranslationKey
  error?: string | null
  autoCompleteValue?: string
}

export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(
  function PasswordField(
    { label = 'common.password', error, autoCompleteValue, className, ...rest },
    ref,
  ) {
    const { t } = useI18n()
    const [visible, setVisible] = useState(false)
    const id = useId()
    const errorId = `${id}-error`

    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-sm font-medium text-[var(--ink-2)]">
          {t(label)}
        </label>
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
              'min-h-11 w-full rounded-lg border bg-[var(--surface)] px-3 py-2 pe-16 text-sm text-[var(--ink)] shadow-sm transition-colors',
              'placeholder:text-[var(--faint)] focus:outline-none focus:ring-2 focus:ring-offset-1',
              'bg-[var(--surface)] text-[var(--ink-2)] dark:placeholder:text-[var(--faint)] focus:ring-offset-[var(--surface)]',
              error
                ? 'border-[var(--bad)] focus:border-[var(--bad)] focus:ring-[var(--bad)]'
                : 'border-[var(--line-strong)] focus:border-[var(--accent)] focus:ring-[var(--accent)] border-[var(--line-strong)]',
              className,
            )}
            {...rest}
          />
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={t(visible ? 'common.hidePassword' : 'common.showPassword')}
            className="absolute inset-inline-end-1 top-1/2 -translate-y-1/2 rounded px-2 py-1 text-xs font-semibold text-[var(--muted)] hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] text-[var(--muted)] dark:hover:bg-[var(--surface-2)]"
          >
            {visible ? t('common.hidePassword') : t('common.showPassword')}
          </button>
        </div>
        {error ? (
          <p id={errorId} className="text-xs font-medium text-[var(--bad)]">
            {error.startsWith('validation.') || error.startsWith('auth.error.') ? t(error as TranslationKey) : error}
          </p>
        ) : null}
      </div>
    )
  },
)

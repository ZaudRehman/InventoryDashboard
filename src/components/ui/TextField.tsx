import { forwardRef, useId, type InputHTMLAttributes } from 'react'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { cn } from '../../lib/utils'

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: TranslationKey
  /** Translation key for the error, or a ready string. */
  error?: string | null
  hint?: string
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, error, hint, className, ...rest },
  ref,
) {
  const { t } = useI18n()
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-[var(--ink-2)]">
        {t(label)}
      </label>
      <input
        ref={ref}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'min-h-11 w-full rounded-lg border bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)] shadow-sm transition-colors',
          'placeholder:text-[var(--faint)] focus:outline-none focus:ring-2 focus:ring-offset-1',
          'bg-[var(--surface)] text-[var(--ink-2)] dark:placeholder:text-[var(--faint)] focus:ring-offset-[var(--surface)]',
          error
            ? 'border-[var(--bad)] focus:border-[var(--bad)] focus:ring-[var(--bad)]'
            : 'border-[var(--line-strong)] focus:border-[var(--accent)] focus:ring-[var(--accent)] border-[var(--line-strong)]',
          className,
        )}
        {...rest}
      />
      {hint ? (
        <p id={hintId} className="text-xs text-[var(--faint)]">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs font-medium text-[var(--bad)]">
          {error.startsWith('validation.') || error.startsWith('auth.error.') ? t(error as TranslationKey) : error}
        </p>
      ) : null}
    </div>
  )
})

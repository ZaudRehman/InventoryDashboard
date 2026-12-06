import { forwardRef, useId, type InputHTMLAttributes } from 'react'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { cn } from '../../lib/utils'

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: TranslationKey
  labelText?: string
  error?: string | null
  hint?: string
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, labelText, error, hint, className, ...rest },
  ref,
) {
  const { t } = useI18n()
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="eyebrow">
        {labelText ?? t(label)}
      </label>
      <input
        ref={ref}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'min-h-11 w-full rounded-sm border bg-[var(--surface)] px-3 text-[14px] text-[var(--ink)]',
          'placeholder:text-[var(--faint)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/15',
          error
            ? 'border-[var(--bad)]'
            : 'border-[var(--line-strong)] hover:border-[var(--muted)]',
        )}
        {...rest}
      />
      {hint ? <p id={hintId} className="text-[11px] text-[var(--faint)]">{hint}</p> : null}
      {error ? (
        <p id={errorId} className="text-[12px] text-[var(--bad)]">
          {error.startsWith('validation.') || error.startsWith('auth.error.')
            ? t(error as TranslationKey)
            : error}
        </p>
      ) : null}
    </div>
  )
})

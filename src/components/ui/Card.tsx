import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

/**
 * Quiet surface group. Pages that need a raised panel (auth, error states)
 * opt in explicitly with `border p-6`; ordinary content just sits on the page.
 */
export function Card({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('rounded-xl bg-[var(--surface)] p-5', className)}>{children}</div>
  )
}

import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'info'

const DOTS: Record<Tone, string> = {
  success: 'bg-[var(--ok)]',
  warning: 'bg-[var(--warn)]',
  danger: 'bg-[var(--bad)]',
  neutral: 'bg-[var(--faint)]',
  info: 'bg-[var(--ink)]',
}

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--ink-2)]">
      <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOTS[tone])} />
      {children}
    </span>
  )
}

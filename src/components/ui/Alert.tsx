import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

type Tone = 'error' | 'success' | 'info'

const TONES: Record<Tone, string> = {
  error: 'border-l-[var(--bad)] text-[var(--bad)]',
  success: 'border-l-[var(--ok)] text-[var(--ok)]',
  info: 'border-l-[var(--ink)] text-[var(--ink)]',
}

export function Alert({ tone = 'info', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'rounded-sm border border-[var(--line)] border-l-2 bg-[var(--surface-2)] px-4 py-3 text-[13px]',
        TONES[tone],
      )}
    >
      {children}
    </div>
  )
}

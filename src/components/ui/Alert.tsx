import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

type Tone = 'error' | 'success' | 'info'

const TONES: Record<Tone, string> = {
  error:
    'border-[var(--bad)] bg-[var(--bad-soft)] text-[var(--bad)] border-[var(--bad)] bg-[var(--bad-soft)] text-[var(--bad)]',
  success:
    'border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)] border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)]',
  info:
    'border-[var(--line-strong)] bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-soft)] bg-[var(--accent-soft)] text-[var(--accent)]',
}

export function Alert({ tone = 'info', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('rounded-lg border px-3 py-2.5 text-sm', TONES[tone])}
    >
      {children}
    </div>
  )
}

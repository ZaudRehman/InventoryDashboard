import type { ReactNode } from 'react'

export function PageHeader({
  index,
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  index?: string
  eyebrow: string
  title: string
  subtitle?: string
  actions?: ReactNode
}) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-6 border-b border-[var(--line)] pb-7">
      <div className="min-w-0">
        <p className="eyebrow flex items-center gap-3">
          {index ? <span className="num text-[var(--ink)]">{index}</span> : null}
          {eyebrow}
        </p>
        <h1 className="display mt-3 text-[var(--ink)]">{title}</h1>
        {subtitle ? <p className="mt-3 max-w-2xl text-[13px] text-[var(--muted)]">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { cn } from '../../lib/utils'

export function ProductThumb({
  path,
  name,
  brand,
  size = 40,
  fill = false,
  className,
}: {
  path: string | null
  name: string
  brand: string
  size?: number
  fill?: boolean
  className?: string
}) {
  const [failed, setFailed] = useState(false)
  const initial = brand.trim().charAt(0).toUpperCase() || '?'
  const style = fill ? undefined : { width: size, height: size }

  if (!path || failed) {
    return (
      <span
        style={style}
        aria-label={`${name} placeholder`}
        className={cn(
          'inline-flex shrink-0 items-center justify-center bg-[var(--surface-2)] font-mono text-[var(--muted)]',
          fill ? 'h-full w-full text-4xl' : 'rounded-sm text-[11px]',
          className,
        )}
      >
        {initial}
      </span>
    )
  }

  return (
    <img
      src={supabase.storage.from('product-photos').getPublicUrl(path).data.publicUrl}
      alt={name}
      loading="lazy"
      onError={() => setFailed(true)}
      style={style}
      className={cn(
        fill ? 'h-full w-full object-contain' : 'shrink-0 rounded-sm object-cover',
        className,
      )}
    />
  )
}

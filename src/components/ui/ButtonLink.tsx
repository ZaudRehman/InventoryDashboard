import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { buttonClass } from './Button'

/** Navigation that must look like a button, using the same tokens as Button. */
export function ButtonLink({
  to,
  variant = 'primary',
  children,
  className,
}: {
  to: string
  variant?: 'primary' | 'secondary'
  children: ReactNode
  className?: string
}) {
  return (
    <Link to={to} className={buttonClass(variant, className)}>
      {children}
    </Link>
  )
}

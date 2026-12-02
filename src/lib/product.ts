import type { TranslationKey } from './i18n'
import type { StockMovement } from '../types/database'

export type MovementDirection = 'in' | 'out' | 'adjustment'

export const DIRECTION_TYPES: Record<MovementDirection, StockMovement['type'][]> = {
  in: ['purchase', 'return', 'opening'],
  out: ['sale', 'damage', 'sample'],
  adjustment: ['adjustment'],
}

export const MOVEMENT_TYPE_KEY: Record<StockMovement['type'], TranslationKey> = {
  opening: 'product.movement.type.opening',
  purchase: 'product.movement.type.purchase',
  sale: 'product.movement.type.sale',
  return: 'product.movement.type.return',
  adjustment: 'product.movement.type.adjustment',
  damage: 'product.movement.type.damage',
  sample: 'product.movement.type.sample',
}

/** Converts a positive form amount into the stored signed movement. */
export function signedChange(direction: MovementDirection, amount: number): number {
  if (direction === 'in') return amount
  if (direction === 'out') return -amount
  return amount
}

/** Returns null when the entered amount is invalid for the chosen direction. */
export function parseMovementAmount(direction: MovementDirection, raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^-?\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value === 0) return null
  return direction === 'adjustment' ? value : Math.abs(value)
}

export function stocktakeDifference(counted: number, current: number): number {
  return counted - current
}

export function photoUrl(path: string | null, publicUrl: (path: string) => string): string | null {
  return path ? publicUrl(path) : null
}

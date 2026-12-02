import { describe, expect, it } from 'vitest'
import {
  DIRECTION_TYPES,
  MOVEMENT_TYPE_KEY,
  parseMovementAmount,
  signedChange,
  stocktakeDifference,
} from '../src/lib/product'

describe('movement helpers', () => {
  it('converts directions into signed changes', () => {
    expect(signedChange('in', 7)).toBe(7)
    expect(signedChange('out', 7)).toBe(-7)
    expect(signedChange('adjustment', -3)).toBe(-3)
  })

  it('parses amounts by direction', () => {
    expect(parseMovementAmount('in', '5')).toBe(5)
    expect(parseMovementAmount('out', '5')).toBe(5)
    expect(parseMovementAmount('adjustment', '-5')).toBe(-5)
    expect(parseMovementAmount('in', '-5')).toBe(5)
    expect(parseMovementAmount('out', '0')).toBeNull()
    expect(parseMovementAmount('in', 'abc')).toBeNull()
    expect(parseMovementAmount('in', '5.5')).toBeNull()
  })

  it('offers only valid reasons for each direction', () => {
    expect(DIRECTION_TYPES.in).toContain('purchase')
    expect(DIRECTION_TYPES.in).not.toContain('sale')
    expect(DIRECTION_TYPES.out).toContain('sale')
    expect(DIRECTION_TYPES.out).not.toContain('purchase')
    expect(DIRECTION_TYPES.adjustment).toEqual(['adjustment'])
    for (const types of Object.values(DIRECTION_TYPES)) {
      for (const type of types) expect(MOVEMENT_TYPE_KEY[type]).toBeTruthy()
    }
  })

  it('computes a stocktake difference', () => {
    expect(stocktakeDifference(18, 20)).toBe(-2)
    expect(stocktakeDifference(25, 20)).toBe(5)
    expect(stocktakeDifference(20, 20)).toBe(0)
  })
})

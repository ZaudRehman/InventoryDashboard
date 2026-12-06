import { describe, expect, it } from 'vitest'
import {
  countProductsWithKey,
  guessGridMapping,
  gridRowsHaveErrors,
  isValidColumnKey,
  mergedPreview,
  parseGridText,
  rowsFromGrid,
} from '../src/lib/grid'
import type { Product, ProductColumn } from '../src/types/database'

const columns: ProductColumn[] = [
  { key: 'finish', label: 'Finish', type: 'text' },
  { key: 'pack_size', label: 'Pack size', type: 'text' },
]

describe('grid column keys', () => {
  it('rejects reserved and malformed keys', () => {
    expect(isValidColumnKey('finish')).toBe(true)
    expect(isValidColumnKey('brand')).toBe(false)
    expect(isValidColumnKey('1bad')).toBe(false)
    expect(isValidColumnKey('has space')).toBe(false)
  })
})

describe('header-based paste mapping', () => {
  it('maps by header name, not column position', () => {
    const grid = parseGridText(
      'Pack size\tBRAND\tFinish\tPRODUCT\tQTY\tUNIT PRICE\n10\tPLATO\tGlossy\tPanel\t12\t25.50',
    )
    const mapping = guessGridMapping(grid[0] ?? [], columns)
    const rows = rowsFromGrid(grid, mapping)

    expect(rows).toEqual([
      {
        brand: 'PLATO',
        name: 'Panel',
        sku: undefined,
        name_ar: undefined,
        category: undefined,
        quantity: 12,
        unit_price: 25.5,
        cost_price: undefined,
        reorder_level: undefined,
        pieces_per_carton: undefined,
        custom_fields: { finish: 'Glossy', pack_size: '10' },
      },
    ])
    expect(gridRowsHaveErrors(rows)).toBe(false)
  })

  it('flags invalid rows and does not accept a missing brand', () => {
    const grid = parseGridText('BRAND\tPRODUCT\tQTY\n\tNo brand\t2')
    const rows = rowsFromGrid(grid, guessGridMapping(grid[0] ?? [], columns))
    expect(rows[0]?.brand).toBe('')
    expect(gridRowsHaveErrors(rows)).toBe(true)
  })
})

describe('merge preview', () => {
  const product = {
    id: 'p1',
    brand: 'PLATO',
    name: 'Panel',
    custom_fields: { wattage: '100W', supplier: 'Acme' },
  } as unknown as Product

  it('shows the value a merge would produce', () => {
    expect(mergedPreview([product], ['wattage', 'supplier'], ' / ')).toEqual([
      { name: 'Panel', result: '100W / Acme' },
    ])
    expect(countProductsWithKey([product], 'wattage')).toBe(1)
    expect(countProductsWithKey([product], 'missing')).toBe(0)
  })
})

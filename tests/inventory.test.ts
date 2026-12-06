import { describe, expect, it } from 'vitest'
import {
  guessMapping,
  mapRows,
  parseCsv,
  productStatus,
  toCsv,
  validateImportRows,
} from '../src/lib/inventory'
import type { Product } from '../src/types/database'

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 'p1',
    sku: null,
    brand: 'PLATO',
    name: 'Panel light',
    name_ar: null,
    category: null,
    unit_price: 10,
    cost_price: null,
    reorder_level: null,
    pieces_per_carton: null,
    photo_path: null,
    unit: 'PCS',
    custom_fields: {},
    notes: null,
    wattage: null,
    colour_temperature: null,
    supplier: null,
    quantity: 20,
    is_active: true,
    archived_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

describe('productStatus', () => {
  it('uses the global threshold only when no reorder level is set', () => {
    expect(productStatus(product({ quantity: 0 }), 10)).toBe('out')
    expect(productStatus(product({ quantity: 5 }), 10)).toBe('low')
    expect(productStatus(product({ quantity: 11 }), 10)).toBe('ok')
    expect(productStatus(product({ quantity: 5, reorder_level: 2 }), 10)).toBe('ok')
  })
})

describe('parseCsv', () => {
  it('reads quoted commas, escaped quotes, embedded newlines and CRLF', () => {
    const text = '\uFEFFBRAND,PRODUCT,QUANTITY\r\n"PLATO","Panel, 36W",12\r\n"OS","Lamp ""A""\nline 2",3\r\n'
    expect(parseCsv(text)).toEqual([
      ['BRAND', 'PRODUCT', 'QUANTITY'],
      ['PLATO', 'Panel, 36W', '12'],
      ['OS', 'Lamp "A"\nline 2', '3'],
    ])
  })

  it('drops empty rows', () => {
    expect(parseCsv('A,B\n\n , \n1,2\n')).toEqual([
      ['A', 'B'],
      ['1', '2'],
    ])
  })
})

describe('toCsv', () => {
  it('quotes cells containing delimiters and includes a UTF-8 BOM', () => {
    expect(toCsv([['a', 'b,c'], ['d"e', 'f']])).toBe('\uFEFFa,"b,c"\r\n"d""e",f')
  })
})

describe('PLATO workbook preset', () => {
  it('maps brand, product, unit price (G) and current quantity (Z), skipping the total row', () => {
    const blank = Array(30).fill('')
    const header = [...blank]
    header[0] = 'BRAND'
    header[1] = 'PRODUCTS'
    const product = [...blank]
    product[0] = 'PLATO'
    product[1] = 'FL 100W'
    product[6] = '60'
    product[25] = '72'
    const total = [...blank]
    total[2] = 'TOTAL PCS'
    total[25] = '21716'

    const mapping = {
      brand: 0,
      name: 1,
      sku: null,
      name_ar: null,
      category: null,
      quantity: 25,
      unit_price: 6,
      cost_price: null,
      reorder_level: null,
      pieces_per_carton: null,
    }

    const records = mapRows([blank, blank, header, product, total], mapping, 3)
    expect(records).toEqual([{ brand: 'PLATO', name: 'FL 100W', quantity: '72', unit_price: '60' }])
    expect(validateImportRows(records)).toEqual([])
  })
})

describe('import mapping', () => {
  const headers = ['Brand', 'Product', 'SKU', 'Opening Qty', 'Unit Price', 'AZEEZ']

  it('recognises common spreadsheet headers and ignores unknown columns', () => {
    const mapping = guessMapping(headers)
    expect(mapping.brand).toBe(0)
    expect(mapping.name).toBe(1)
    expect(mapping.sku).toBe(2)
    expect(mapping.quantity).toBe(3)
    expect(mapping.unit_price).toBe(4)
    expect(mapping.cost_price).toBeNull()
  })

  it('ignores blank spacer rows and the typed TOTAL row', () => {
    const rows = [
      ['BRAND', 'PRODUCT', 'OPENING QTY'],
      ['PLATO', 'Panel light', '12'],
      ['', '', ''],
      ['', 'TOTAL', '12'],
      ['', '', '21716'],
    ]
    const records = mapRows(rows, guessMapping(rows[0] ?? []), 1)
    expect(records).toEqual([{ brand: 'PLATO', name: 'Panel light', quantity: '12' }])
  })

  it('maps rows and flags invalid values before import', () => {
    const rows = [
      ['BRAND', 'PRODUCT', 'SKU', 'OPENING QTY', 'UNIT PRICE', 'AZEEZ'],
      ['PLATO', 'Panel light', 'P-1', '12', '25.50', 'x'],
      ['', 'Missing brand', 'P-2', '4', '10.00', ''],
      ['OS', 'Lamp', 'P-3', 'many', '10.005', ''],
    ]
    const mapping = guessMapping(rows[0] ?? [])
    const records = mapRows(rows, mapping, 1)
    expect(records[0]).toEqual({
      brand: 'PLATO',
      name: 'Panel light',
      sku: 'P-1',
      quantity: '12',
      unit_price: '25.50',
    })

    const errors = validateImportRows(records)
    expect(errors.map((error) => error.messageKey)).toEqual([
      'import.error.brandName',
      'import.error.quantity',
      'import.error.price',
    ])
  })
})

import { guessMapping, normaliseHeader, parseDelimited } from './inventory'
import type { NewProductInput, Product, ProductColumn } from '../types/database'

export type GridMapping = Record<string, number | null>

const RESERVED_KEYS = new Set([
  'id', 'sku', 'brand', 'name', 'name_ar', 'category', 'unit_price',
  'cost_price', 'reorder_level', 'pieces_per_carton', 'wattage',
  'colour_temperature', 'supplier', 'notes', 'photo_path', 'quantity',
  'is_active', 'archived_at', 'created_at', 'updated_at', 'custom_fields',
])

export function isValidColumnKey(key: string): boolean {
  return /^[a-z][a-z0-9_]{0,30}$/.test(key) && !RESERVED_KEYS.has(key)
}

export function parseGridText(text: string): string[][] {
  return parseDelimited(text, '\t')
}

/** Auto-detects core fields by header name and custom fields by label/key. */
export function guessGridMapping(headers: string[], columns: ProductColumn[]): GridMapping {
  const mapping: GridMapping = { ...guessMapping(headers) }
  const used = new Set<number>(
    Object.values(mapping).filter((value): value is number => value !== null),
  )

  headers.forEach((header, index) => {
    if (used.has(index)) return
    const normalised = normaliseHeader(header)
    for (const column of columns) {
      if (mapping[column.key] !== null && mapping[column.key] !== undefined) continue
      if (
        normalised === normaliseHeader(column.label) ||
        normalised === normaliseHeader(column.key)
      ) {
        mapping[column.key] = index
        used.add(index)
        return
      }
    }
  })

  for (const column of columns) {
    if (mapping[column.key] === undefined) mapping[column.key] = null
  }
  return mapping
}

export function rowsFromGrid(grid: string[][], mapping: GridMapping, headerRow = 1): NewProductInput[] {
  return grid.slice(headerRow).map((row) => {
    const value = (field: string) => {
      const index = mapping[field]
      return index === null || index === undefined ? '' : (row[index] ?? '').trim()
    }
    const customFields: Record<string, string> = {}
    for (const [key, index] of Object.entries(mapping)) {
      if (index === null || index === undefined || RESERVED_KEYS.has(key)) continue
      const cell = (row[index] ?? '').trim()
      if (cell !== '') customFields[key] = cell
    }
    return {
      brand: value('brand'),
      name: value('name'),
      sku: value('sku') || undefined,
      name_ar: value('name_ar') || undefined,
      category: value('category') || undefined,
      quantity: value('quantity') === '' ? 0 : Number(value('quantity')),
      unit_price: value('unit_price') === '' ? undefined : Number(value('unit_price')),
      cost_price: value('cost_price') === '' ? undefined : Number(value('cost_price')),
      reorder_level: value('reorder_level') === '' ? undefined : Number(value('reorder_level')),
      pieces_per_carton: value('pieces_per_carton') === '' ? undefined : Number(value('pieces_per_carton')),
      custom_fields: customFields,
    }
  })
}

export function gridRowsHaveErrors(rows: NewProductInput[]): boolean {
  return rows.some(
    (row) =>
      !row.brand?.trim() ||
      !row.name?.trim() ||
      !Number.isInteger(row.quantity ?? 0) ||
      (row.quantity ?? 0) < 0 ||
      [row.unit_price, row.cost_price].some(
        (value) => value !== undefined && (!Number.isFinite(value) || value < 0),
      ),
  )
}

export function mergedPreview(
  products: Product[],
  sources: string[],
  separator: string,
  limit = 5,
): Array<{ name: string; result: string }> {
  return products.slice(0, limit).map((product) => {
    const values = sources
      .map((key) => (product.custom_fields?.[key] ?? '').trim())
      .filter((value) => value !== '')
    return { name: product.name, result: values.join(separator) }
  })
}

export function countProductsWithKey(products: Product[], key: string): number {
  return products.filter((product) => {
    const value = product.custom_fields?.[key]
    return value !== null && value !== undefined && String(value).trim() !== ''
  }).length
}

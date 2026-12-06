import type { Product, ProductStatus } from '../types/database'

export const IMPORT_FIELDS = [
  'brand',
  'name',
  'sku',
  'name_ar',
  'category',
  'quantity',
  'unit_price',
  'cost_price',
  'reorder_level',
  'pieces_per_carton',
] as const

export type ImportFieldKey = (typeof IMPORT_FIELDS)[number]
export type ImportMapping = Record<ImportFieldKey, number | null>

export function productStatus(product: Product, threshold: number): ProductStatus {
  if (product.quantity <= 0) return 'out'
  return product.quantity <= (product.reorder_level ?? threshold) ? 'low' : 'ok'
}

export function formatMoney(value: number | null | undefined, language: 'en' | 'ar', currency: string): string {
  if (value === null || value === undefined) return '-'
  return new Intl.NumberFormat(language === 'ar' ? 'ar-SA' : 'en-GB', {
    style: 'currency',
    currency,
    maximumFractionDigits: 2,
  }).format(value)
}

function escapeCsv(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(rows: unknown[][]): string {
  // BOM makes Excel read UTF-8 Arabic product names correctly.
  return `\uFEFF${rows.map((row) => row.map(escapeCsv).join(',')).join('\r\n')}`
}

export function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

/** Handles quoted fields, escaped quotes, embedded newlines, CRLF and BOM. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const input = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let index = 0; index < input.length; index++) {
    const char = input[index] ?? ''
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }

    if (char === '"') {
      quoted = true
    } else if (char === delimiter) {
      row.push(field)
      field = ''
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && input[index + 1] === '\n') index++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((candidate) => candidate.some((cell) => cell.trim() !== ''))
}

export function parseCsv(text: string): string[][] {
  return parseDelimited(text, ',')
}

const ALIASES: Record<ImportFieldKey, string[]> = {
  brand: ['brand', 'make', ' marca', 'العلامة', 'البراند'],
  name: ['product', 'productname', 'item', 'description', 'name', 'المنتج', 'الاسم'],
  sku: ['sku', 'code', 'productcode', 'partno', 'الرمز'],
  name_ar: ['namear', 'arabicname', 'الاسمعربي', 'الاسمبالعربي'],
  category: ['category', 'type', 'الفئة'],
  quantity: ['quantity', 'qty', 'openingqty', 'openingquantity', 'stock', 'currentqty', 'الكمية'],
  unit_price: ['unitprice', 'price', 'rate', 'sellprice', 'السعر'],
  cost_price: ['cost', 'costprice', 'التكلفة'],
  reorder_level: ['reorderlevel', 'reorder', 'minqty', 'حدالطلب'],
  pieces_per_carton: ['piecespercarton', 'carton', 'pack', 'pcspercarton', 'الكرتون'],
}

export function normaliseHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]/g, '')
}

export function guessMapping(headers: string[]): ImportMapping {
  const mapping: ImportMapping = {
    brand: null,
    name: null,
    sku: null,
    name_ar: null,
    category: null,
    quantity: null,
    unit_price: null,
    cost_price: null,
    reorder_level: null,
    pieces_per_carton: null,
  }
  const used = new Set<number>()

  headers.forEach((header, index) => {
    const normalised = normaliseHeader(header)
    for (const [field, aliases] of Object.entries(ALIASES) as Array<[ImportFieldKey, string[]]>) {
      if (mapping[field] !== null || used.has(index)) continue
      if (aliases.some((alias) => normalised === normaliseHeader(alias))) {
        mapping[field] = index
        used.add(index)
        break
      }
    }
  })
  return mapping
}

export function mapRows(
  rows: string[][],
  mapping: ImportMapping,
  headerRowCount: number,
): Array<Record<string, string>> {
  const fields = Object.entries(mapping).filter(([, index]) => index !== null) as Array<
    [ImportFieldKey, number]
  >
  return rows
    .slice(headerRowCount)
    .map((row) => {
      const record: Record<string, string> = {}
      for (const [field, index] of fields) record[field] = (row[index] ?? '').trim()
      return record
    })
    .filter((record) => {
      const name = (record.name ?? '').toUpperCase()
      // The Excel sheet has a typed TOTAL row and blank spacer rows.
      // Drop blank spacer rows and the typed TOTAL row. A row with only a
      // quantity but no brand/name (the workbook total) is not a product.
      const hasIdentity =
        (record.brand ?? '').trim() !== '' || (record.name ?? '').trim() !== ''
      return hasIdentity && name !== 'TOTAL'
    })
}

const WHOLE_NUMBER = /^\d+$/
const DECIMAL_NUMBER = /^\d+(\.\d{1,2})?$/

/** Fast client-side preview validation; the database repeats every check. */
export function validateImportRows(rows: Array<Record<string, string>>): Array<{
  row: number
  messageKey: 'import.error.brandName' | 'import.error.quantity' | 'import.error.price'
}> {
  const errors: Array<{
    row: number
    messageKey: 'import.error.brandName' | 'import.error.quantity' | 'import.error.price'
  }> = []

  rows.forEach((row, index) => {
    if (!(row.brand ?? '').trim() || !(row.name ?? '').trim()) {
      errors.push({ row: index + 1, messageKey: 'import.error.brandName' })
      return
    }
    const quantity = (row.quantity ?? '').trim()
    if (!WHOLE_NUMBER.test(quantity)) {
      errors.push({ row: index + 1, messageKey: 'import.error.quantity' })
    }
    for (const field of ['unit_price', 'cost_price'] as const) {
      const value = (row[field] ?? '').trim()
      if (value && !DECIMAL_NUMBER.test(value)) {
        errors.push({ row: index + 1, messageKey: 'import.error.price' })
        break
      }
    }
  })

  return errors
}

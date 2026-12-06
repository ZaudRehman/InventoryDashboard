import { describe, expect, it } from 'vitest'
import {
  DELIVERY_STATUS_KEY,
  DOCUMENT_STATUS_KEY,
  PAYMENT_METHOD_KEY,
  buildZatcaQrPayload,
  computeInvoiceTotals,
} from '../src/lib/invoicing'
import type { InvoiceLineInput } from '../src/types/database'

describe('computeInvoiceTotals', () => {
  it('computes VAT without a discount', () => {
    const totals = computeInvoiceTotals(
      [{ product_id: 'p', quantity: 3, unit_price: 10, vat_rate: 15 }],
      0,
      15,
    )
    expect(totals.subtotal).toBe(30)
    expect(totals.vatAmount).toBe(4.5)
    expect(totals.total).toBe(34.5)
  })

  it('matches the S1306 sample line: 30 x 53.00 with 15 percent VAT', () => {
    const totals = computeInvoiceTotals(
      [{ product_id: 'p', quantity: 30, unit_price: 53, vat_rate: 15 }],
      0,
      15,
    )
    expect(totals.subtotal).toBe(1590)
    expect(totals.vatAmount).toBe(238.5)
    expect(totals.total).toBe(1828.5)
  })

  it('allocates an invoice discount exactly across lines', () => {
    const lines: InvoiceLineInput[] = [
      { product_id: 'p1', quantity: 2, unit_price: 10, discount: 0, vat_rate: 15 },
      { product_id: 'p2', quantity: 1, unit_price: 20, discount: 5, vat_rate: 15 },
    ]
    const totals = computeInvoiceTotals(lines, 5, 15)
    expect(totals.subtotal).toBe(40)
    expect(totals.discount).toBe(10)
    expect(totals.lineTotals[0]).toBe(19.71)
    expect(totals.lineTotals[1]).toBe(14.79)
    expect(totals.total).toBe(34.5)
    expect(totals.lineTotals.reduce((sum, value) => sum + value, 0)).toBeCloseTo(totals.total, 2)
  })

  it('rejects a discount larger than the invoice value', () => {
    expect(() =>
      computeInvoiceTotals([{ product_id: 'p', quantity: 1, unit_price: 10 }], 11, 15),
    ).toThrow()
  })

  it('uses the default VAT rate when a line does not specify one', () => {
    const totals = computeInvoiceTotals([{ product_id: 'p', quantity: 1, unit_price: 100 }], 0, 15)
    expect(totals.vatAmount).toBe(15)
    expect(totals.total).toBe(115)
  })
})

describe('ZATCA QR payload', () => {
  it('encodes tag-length-value fields 1-5', () => {
    const payload = buildZatcaQrPayload({
      sellerName: 'PLATO',
      vatNumber: '300000000000003',
      timestamp: '2026-12-01T10:00:00.000Z',
      total: 115,
      vatAmount: 15,
    })
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
    const decoded: Record<number, string> = {}
    let index = 0
    while (index < bytes.length) {
      const tag = bytes[index++]!
      const length = bytes[index++]!
      decoded[tag] = Array.from(bytes.slice(index, index + length))
        .map((byte) => String.fromCharCode(byte))
        .join('')
      index += length
    }
    expect(decoded[1]).toBe('PLATO')
    expect(decoded[2]).toBe('300000000000003')
    expect(decoded[3]).toBe('2026-12-01T10:00:00.000Z')
    expect(decoded[4]).toBe('115.00')
    expect(decoded[5]).toBe('15.00')
  })
})

describe('status and method labels', () => {
  it('has a translation key for every status, delivery state and method', () => {
    for (const key of Object.values(DOCUMENT_STATUS_KEY)) expect(key).toMatch(/^invoice\./)
    for (const key of Object.values(DELIVERY_STATUS_KEY)) expect(key).toMatch(/^invoice\./)
    for (const key of Object.values(PAYMENT_METHOD_KEY)) expect(key).toMatch(/^invoice\./)
  })
})

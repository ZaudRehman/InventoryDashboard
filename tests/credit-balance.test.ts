import { describe, expect, it } from 'vitest'
import { computeInvoiceBalance } from '../src/lib/invoicing'

describe('credit note balance', () => {
  it('subtracts a partial credit note from the balance', () => {
    const result = computeInvoiceBalance(345, 50, 115)
    expect(result.balance).toBe(180)
    expect(result.creditNoteTotal).toBe(115)
    expect(result.refundDue).toBe(0)
    expect(result.paymentStatus).toBe('part_paid')
  })

  it('shows customer credit when a full credit follows a payment', () => {
    const result = computeInvoiceBalance(345, 50, 345)
    expect(result.balance).toBe(0)
    expect(result.refundDue).toBe(50)
    expect(result.paymentStatus).toBe('credit_balance')
  })

  it('shows customer credit when a credit note follows full payment', () => {
    const result = computeInvoiceBalance(345, 345, 115)
    expect(result.balance).toBe(0)
    expect(result.refundDue).toBe(115)
    expect(result.paymentStatus).toBe('credit_balance')
  })

  it('marks overpayment when payments alone exceed the invoice', () => {
    const result = computeInvoiceBalance(345, 400, 0)
    expect(result.balance).toBe(0)
    expect(result.refundDue).toBe(55)
    expect(result.paymentStatus).toBe('overpaid')
  })

  it('leaves an unpaid invoice unchanged', () => {
    const result = computeInvoiceBalance(345, 0, 0)
    expect(result.balance).toBe(345)
    expect(result.refundDue).toBe(0)
    expect(result.paymentStatus).toBe('unpaid')
  })
})

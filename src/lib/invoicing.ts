import type { TranslationKey } from './i18n'
import type {
  DeliveryStatus,
  DocumentStatus,
  InvoiceLineInput,
  PaymentMethod,
  ZatcaStatus,
} from '../types/database'

export type InvoiceTotals = {
  subtotal: number
  discount: number
  vatAmount: number
  total: number
  lineTotals: number[]
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

/** Mirrors create_invoice() in migration 0004 exactly, including the final-line remainder. */
export function computeInvoiceTotals(
  lines: InvoiceLineInput[],
  invoiceDiscount: number,
  defaultVatRate: number,
): InvoiceTotals {
  if (lines.some((line) => !Number.isInteger(line.quantity))) {
    throw new Error('Quantity must be a whole number')
  }
  const nets = lines.map(
    (line) => line.quantity * line.unit_price - (line.discount ?? 0),
  )
  const totalNet = nets.reduce((sum, net) => sum + net, 0)
  if (invoiceDiscount < 0 || invoiceDiscount > totalNet) {
    throw new Error('Discount is outside the invoice value')
  }

  let allocated = 0
  let subtotal = 0
  let lineDiscountTotal = 0
  let vatAmount = 0
  let total = 0
  const lineTotals: number[] = []

  nets.forEach((net, index) => {
    const allocation =
      index === nets.length - 1
        ? invoiceDiscount - allocated
        : round2((invoiceDiscount * net) / totalNet)
    if (index < nets.length - 1) allocated += allocation

    const lineNet = round2(net - allocation)
    const rate = lines[index]?.vat_rate ?? defaultVatRate
    const vat = round2((lineNet * rate) / 100)
    const lineTotal = round2(lineNet + vat)

    subtotal += lines[index]!.quantity * lines[index]!.unit_price
    lineDiscountTotal += lines[index]!.discount ?? 0
    vatAmount += vat
    total += lineTotal
    lineTotals.push(lineTotal)
  })

  return {
    subtotal: round2(subtotal),
    discount: round2(lineDiscountTotal + invoiceDiscount),
    vatAmount: round2(vatAmount),
    total: round2(total),
    lineTotals,
  }
}

export const DOCUMENT_STATUS_KEY: Record<DocumentStatus, TranslationKey> = {
  draft: 'invoice.status.draft',
  issued: 'invoice.status.issued',
  paid: 'invoice.status.paid',
  part_paid: 'invoice.status.partPaid',
  void: 'invoice.status.void',
  sent: 'invoice.status.sent',
  accepted: 'invoice.status.accepted',
  rejected: 'invoice.status.rejected',
  expired: 'invoice.status.expired',
  superseded: 'invoice.status.superseded',
  converted: 'invoice.status.converted',
}

export const PAYMENT_METHOD_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: 'invoice.payment.cash',
  bank_transfer: 'invoice.payment.bankTransfer',
  card: 'invoice.payment.card',
  cheque: 'invoice.payment.cheque',
}

export const DELIVERY_STATUS_KEY: Record<DeliveryStatus, TranslationKey> = {
  not_delivered: 'invoice.delivery.notDelivered',
  partly_delivered: 'invoice.delivery.partly',
  delivered: 'invoice.delivery.delivered',
}

export function computeInvoiceBalance(total: number, paid: number, credited: number) {
  const applied = paid + credited
  return {
    balance: Math.max(0, Number((total - applied).toFixed(2))),
    creditNoteTotal: Number(credited.toFixed(2)),
    refundDue: Math.max(0, Number((applied - total).toFixed(2))),
    paymentStatus: applied <= 0
      ? 'unpaid'
      : paid > total
        ? 'overpaid'
        : applied > total
          ? 'credit_balance'
          : applied >= total
            ? 'paid'
            : 'part_paid',
  } as const
}

export const ZATCA_STATUS_KEY: Record<ZatcaStatus, TranslationKey> = {
  not_applicable: 'invoice.zatca.notApplicable',
  pending: 'invoice.zatca.pending',
  cleared: 'invoice.zatca.cleared',
  reported: 'invoice.zatca.reported',
  rejected: 'invoice.zatca.rejected',
  warning: 'invoice.zatca.warning',
}

export const DOCUMENT_TYPE_KEY = {
  invoice: 'invoice.type.invoice',
  credit_note: 'invoice.type.creditNote',
  quotation: 'invoice.type.quotation',
} as const

/** ZATCA TLV tag-length-value payload, base64 encoded for the QR code. */
export function buildZatcaQrPayload(input: {
  sellerName: string
  vatNumber: string
  timestamp: string
  total: number
  vatAmount: number
}): string {
  const encoder = new TextEncoder()
  const tags: Array<[number, string]> = [
    [1, input.sellerName],
    [2, input.vatNumber],
    [3, input.timestamp],
    [4, input.total.toFixed(2)],
    [5, input.vatAmount.toFixed(2)],
  ]
  const bytes: number[] = []
  for (const [tag, value] of tags) {
    const encoded = encoder.encode(value)
    if (encoded.length > 255) throw new Error('ZATCA QR field is too long')
    bytes.push(tag, encoded.length, ...encoded)
  }
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

import type { TranslationKey } from './i18n'
import type {
  DocumentDetail,
  DocumentStatus,
  QuotationSnapshot,
  Salesman,
  Settings,
} from '../types/database'

export const QUOTATION_STATUS_KEY: Record<
  Extract<DocumentStatus, 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired'>,
  TranslationKey
> = {
  draft: 'invoice.status.draft',
  sent: 'invoice.status.sent',
  accepted: 'invoice.status.accepted',
  rejected: 'invoice.status.rejected',
  expired: 'invoice.status.expired',
}

export function nextStatusActions(
  current: DocumentStatus,
): Array<{ status: Extract<DocumentStatus, 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired'>; key: TranslationKey }> {
  if (current === 'draft') return [{ status: 'sent', key: 'quotation.action.send' }]
  if (current === 'sent') {
    return [
      { status: 'accepted', key: 'quotation.action.accept' },
      { status: 'rejected', key: 'quotation.action.reject' },
      { status: 'expired', key: 'quotation.action.expire' },
      { status: 'draft', key: 'quotation.action.revertDraft' },
    ]
  }
  if (current === 'accepted' || current === 'rejected' || current === 'expired') {
    return [
      { status: 'sent', key: 'quotation.action.send' },
      { status: 'draft', key: 'quotation.action.revertDraft' },
    ]
  }
  return []
}

export function buildQuotationSnapshot(
  detail: DocumentDetail,
  settings: Settings,
): QuotationSnapshot {
  const { document, customer, lines } = detail
  return {
    number: document.number,
    status: document.status,
    issue_date: document.issue_date,
    valid_until: document.valid_until,
    version: document.version,
    currency: document.currency,
    subtotal: document.subtotal,
    discount: document.discount,
    vat_amount: document.vat_amount,
    total: document.total,
    notes: document.notes,
    terms: document.terms,
    company: {
      name: settings.company_name,
      name_ar: settings.company_name_ar,
      address: settings.address,
      vat_number: settings.vat_number,
      commercial_registration: settings.commercial_registration,
      logo_path: settings.logo_path,
      bank_details: settings.bank_details,
    },
    customer: {
      name: customer.name,
      name_ar: customer.name_ar,
      vat_number: customer.vat_number,
      address: customer.address,
    },
    lines: lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unit_price: line.unit_price,
      discount: line.discount,
      vat_rate: line.vat_rate,
      line_total: line.line_total,
    })),
  }
}

export function buildQuotationWhatsAppText(
  detail: DocumentDetail,
  settings: Settings,
  salesman: Salesman | null,
): string {
  const doc = detail.document
  const lines = detail.lines.map((line, index) => {
    const taxable = line.quantity * line.unit_price - line.discount
    const amount = taxable + (taxable * line.vat_rate) / 100
    return `${index + 1}. ${line.description} ${line.quantity} PCS × ${line.unit_price.toFixed(2)} SAR = *${amount.toFixed(2)} SAR*`
  })

  const customerPhone = detail.customer.phone?.trim()
  const header = [detail.customer.name.trim(), customerPhone].filter(Boolean).join('\n')
  const paymentLine = settings.whatsapp_payment_line?.trim() || 'Payment details on request'
  const deliveryLine = settings.whatsapp_delivery_line?.trim() || 'Delivery details on request'

  const vat = doc.vat_amount
  const total = doc.total
  const parts = [
    header,
    '',
    ...lines,
    '',
    `VAT ${settings.vat_rate}%: *${vat.toFixed(2)} SAR*`,
    `*Grand Total: ${total.toFixed(2)} SAR*`,
    '',
    paymentLine,
    '',
    'SALESMAN',
    salesman ? `${salesman.name}${salesman.phone ? `\n${salesman.phone}` : ''}` : 'ADMIN',
    '',
    deliveryLine,
  ]

  if (doc.notes?.trim()) parts.push('', doc.notes.trim())
  return parts.join('\n')
}

export function whatsappUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`
}

export function mailtoUrl(subject: string, body: string, to = ''): string {
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

export async function copyToClipboard(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    // Clipboard API can be blocked in insecure contexts; keep the link visible.
    return false
  }
}

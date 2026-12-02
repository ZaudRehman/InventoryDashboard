import type { TranslationKey } from './i18n'
import type {
  DocumentDetail,
  DocumentStatus,
  QuotationSnapshot,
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

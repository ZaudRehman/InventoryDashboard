import { describe, expect, it } from 'vitest'
import {
  buildQuotationSnapshot,
  mailtoUrl,
  nextStatusActions,
  whatsappUrl,
} from '../src/lib/quotations'
import type { DocumentDetail, Settings } from '../src/types/database'

describe('quotation status transitions', () => {
  it('only allows valid next steps', () => {
    expect(nextStatusActions('draft').map((a) => a.status)).toEqual(['sent'])
    expect(nextStatusActions('sent').map((a) => a.status)).toEqual([
      'accepted',
      'rejected',
      'expired',
      'draft',
    ])
    expect(nextStatusActions('accepted').map((a) => a.status)).toEqual(['sent', 'draft'])
    expect(nextStatusActions('void')).toEqual([])
  })
})

const detail: DocumentDetail = {
  document: {
    id: 'q1',
    type: 'quotation',
    number: 'QT-0001',
    status: 'sent',
    customer_id: 'c1',
    original_document_id: null,
    parent_document_id: null,
    issue_date: '2026-12-01',
    due_date: null,
    valid_until: '2026-12-16',
    currency: 'SAR',
    subtotal: 100,
    discount: 5,
    vat_amount: 14.25,
    total: 109.25,
    notes: null,
    terms: 'Payment in 30 days',
    delivery_status: 'not_delivered',
    delivered_at: null,
    delivery_remarks: null,
    version: 2,
    created_by: null,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
  },
  customer: {
    id: 'c1',
    name: 'Acme',
    name_ar: 'أكيمي',
    vat_number: '123',
    address: 'Dammam',
    phone: null,
    email: 'buyer@example.com',
    notes: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  lines: [
    {
      id: 'l1',
      document_id: 'q1',
      product_id: 'p1',
      description: 'Panel light',
      quantity: 2,
      unit_price: 50,
      discount: 5,
      vat_rate: 15,
      line_total: 109.25,
    },
  ],
  payments: [],
}

const settings: Settings = {
  id: true,
  company_name: 'PLATO',
  company_name_ar: 'بلاتو',
  address: 'Dammam',
  vat_number: '300000',
  commercial_registration: 'CR-1',
  logo_path: null,
  bank_details: 'Bank 123',
  vat_rate: 15,
  currency: 'SAR',
  low_stock_threshold: 10,
  allow_negative_stock: false,
  zatca_enabled: false,
  quotation_validity_days: 15,
  document_number_formats: {},
  terms: 'Default terms',
  updated_at: '2026-01-01T00:00:00Z',
}

describe('quotation snapshot', () => {
  it('captures company, customer, lines and totals for an exact reprint', () => {
    const snapshot = buildQuotationSnapshot(detail, settings)
    expect(snapshot.number).toBe('QT-0001')
    expect(snapshot.version).toBe(2)
    expect(snapshot.company.bank_details).toBe('Bank 123')
    expect(snapshot.customer.name_ar).toBe('أكيمي')
    expect(snapshot.lines).toHaveLength(1)
    expect(snapshot.total).toBe(109.25)
  })
})

describe('sharing links', () => {
  it('encodes share text safely', () => {
    expect(whatsappUrl('hello world')).toBe('https://wa.me/?text=hello%20world')
    const mail = mailtoUrl('Quotation QT-0001', 'See link', 'buyer@example.com')
    expect(mail).toContain('subject=Quotation%20QT-0001')
    expect(mail).toContain('buyer%40example.com')
  })
})

import { describe, expect, it } from 'vitest'
import { computeInvoiceTotals } from '../src/lib/invoicing'
import {
  buildQuotationSnapshot,
  buildQuotationWhatsAppText,
  mailtoUrl,
  nextStatusActions,
  whatsappUrl,
} from '../src/lib/quotations'
import type { DocumentDetail, Settings } from '../src/types/database'

describe('Arabian Desert quotation calculation', () => {
  it('totals 1,006.25 SAR from the sample lines', () => {
    const totals = computeInvoiceTotals(
      [
        { product_id: 'p1', description: '300W APPLE YF 6500K PLATO', quantity: 4, unit_price: 50, vat_rate: 15 },
        { product_id: 'p2', description: '400W APPLE YF 6500K PLATO', quantity: 9, unit_price: 75, vat_rate: 15 },
      ],
      0,
      15,
    )
    expect(totals.subtotal).toBe(875)
    expect(totals.vatAmount).toBe(131.25)
    expect(totals.total).toBe(1006.25)
  })
})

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
    payment_status: 'unpaid',
    balance: 109.25,
    credit_note_total: 0,
    refund_due: 0,
    zatca_status: 'not_applicable',
    print_copy: false,
    is_current: true,
    sent_at: null,
    sent_via: null,
    accepted_at: null,
    accepted_note: null,
    rejected_reason: null,
    converted_invoice_id: null,
    source_quotation_id: null,
    follow_up_at: null,
    payment_terms: null,
    delivery_terms: null,
    request_id: null,
    seller_snapshot: null,
    number_user_defined: false,
    do_no: null,
    lpo_no: null,
    remarks: null,
    zatca_qr: false,
    show_photos: false,
    bank_box: false,
    receiver_signature: false,
    zatca_invoice_type: null,
    buyer_building_number: null,
    buyer_street: null,
    buyer_district: null,
    buyer_city: null,
    buyer_postal_code: null,
    salesman_id: null,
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
    is_prospect: false,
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
      unit: 'PCS',
      vat_category: 'standard',
      vat_reason: null,
    },
  ],
  payments: [],
}

const settings: Settings = {
  id: true,
  company_name: 'PLATO',
  company_name_ar: 'بلاتو',
  address: 'Dammam',
  address_ar: null,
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
  product_columns: [],
  landline: null,
  mobile: null,
  email: null,
  website: null,
  bank_account_name: null,
  bank_name: null,
  iban: null,
  swift: null,
  watermark_enabled: false,
  require_customer_vat_for_invoice: false,
  brand_tagline: null,
  watermark_text: null,
  watermark_path: null,
  whatsapp_payment_line: null,
  whatsapp_delivery_line: null,
  quantity_decimals: 0,
  page_border: false,
  table_min_height: false,
  arabic_header_digits: false,
  receiver_signature: false,
  qr_size_mm: 28,
  zatca_mode: 'off',
  zatca_invoice_type: 'standard',
  seller_building_number: null,
  seller_street: null,
  seller_district: null,
  seller_city: null,
  seller_postal_code: null,
  country: 'Saudi Arabia',
  tagline_ar: null,
  signatory_name: null,
  signatory_title: null,
  stamp_path: null,
  profile_version: 1,
  share_link_minutes: 1440,
  allow_overpayment: false,
  credit_note_limit: null,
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

describe('WhatsApp quotation text', () => {
  it('uses the document data for quantities, VAT and salesman', () => {
    const text = buildQuotationWhatsAppText(
      detail,
      {
        ...settings,
        vat_rate: 15,
        whatsapp_payment_line: 'PAYMENT BANK TRANSFER',
        whatsapp_delivery_line: 'GOODS DELIVERED FROM DAMMAM INVENTORY',
      },
      { id: 's1', name: 'ABDUL AZEEZ', phone: '+966553310915', active: true, created_at: '' },
    )
    expect(text).toContain('Panel light')
    expect(text).toContain('*109.25 SAR*')
    expect(text).toContain('VAT 15%')
    expect(text).toContain('ABDUL AZEEZ')
    expect(text).toContain('Acme')
    expect(text).toContain('PAYMENT BANK TRANSFER')
    expect(text).toContain('GOODS DELIVERED FROM DAMMAM INVENTORY')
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

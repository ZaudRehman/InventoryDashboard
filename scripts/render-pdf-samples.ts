import { buildDefinition, loadFonts, pdfmake } from '../supabase/functions/generate-document-pdf/pdf.ts'
import type { Payload } from '../supabase/functions/generate-document-pdf/pdf.ts'

await loadFonts()
await Deno.mkdir('docs/pdf-samples', { recursive: true })

const now = '2026-12-05T10:00:00.000Z'

const fullProfile = {
  company_name: 'TEST COMPANY LLC',
  company_name_ar: 'شركة الاختبار المحدودة',
  address: 'Building 3331, King Khalid Street, Al Khalidiya, Dammam',
  address_ar: 'مبنى ٣٣٣١، شارع الملك خالد، الحي الخالدية، الدمام',
  vat_number: '300000000000003',
  commercial_registration: '7051443732',
  logo_path: null,
  bank_details: 'Test Bank · Test Account',
  terms: 'CASH PAYMENT | CARD PAYMENT | BANK TRANSFER',
  currency: 'SAR',
  zatca_enabled: false,
  landline: '+966583158305',
  mobile: '+966553310915',
  email: 'test@example.com',
  website: 'www.test.example',
  bank_account_name: 'TEST COMPANY LLC',
  bank_name: 'Test Bank',
  iban: 'SA0000000000000000000000',
  swift: 'TESTSARR',
  watermark_enabled: false,
  brand_tagline: 'TEST TAGLINE',
  tagline_ar: 'شعار تجريبي',
  watermark_text: null,
  watermark_path: null,
  whatsapp_payment_line: 'PAYMENT BANK TRANSFER',
  whatsapp_delivery_line: 'GOODS DELIVERED FROM DAMMAM INVENTORY',
  quantity_decimals: 3,
  page_border: true,
  table_min_height: true,
  arabic_header_digits: false,
  receiver_signature: true,
  qr_size_mm: 28,
  zatca_mode: 'off',
  zatca_invoice_type: 'standard',
  seller_building_number: '3331',
  seller_street: 'King Khalid Street',
  seller_district: 'Al Khalidiya',
  seller_city: 'Dammam',
  seller_postal_code: '32211',
}

const emptyProfile = {
  ...fullProfile,
  company_name: null,
  company_name_ar: null,
  address: null,
  address_ar: null,
  vat_number: null,
  landline: null,
  mobile: null,
  email: null,
  website: null,
  bank_account_name: null,
  bank_name: null,
  iban: null,
  swift: null,
  brand_tagline: null,
  tagline_ar: null,
}

type Line = {
  description: string
  quantity: number
  unit_price: number
  vat_rate: number
}

function payload(
  type: 'invoice' | 'quotation',
  number: string,
  lines: Line[],
  profile: typeof fullProfile,
): Payload {
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.unit_price, 0)
  const vat = Math.round(lines.reduce((sum, line) => sum + (line.quantity * line.unit_price * line.vat_rate) / 100, 0) * 100) / 100
  return {
    document: {
      id: `00000000-0000-4000-8000-${number.replace(/\W/g, '').padEnd(12, '0').slice(0, 12)}`,
      type,
      number,
      status: 'draft',
      issue_date: '2026-12-05',
      due_date: null,
      valid_until: type === 'quotation' ? '2026-12-20' : null,
      currency: 'SAR',
      subtotal,
      discount: 0,
      vat_amount: vat,
      total: Math.round((subtotal + vat) * 100) / 100,
      notes: null,
      terms: profile.terms,
      do_no: null,
      lpo_no: null,
      remarks: null,
      zatca_qr: false,
      number_user_defined: true,
      show_photos: false,
      bank_box: Boolean(profile.bank_account_name),
      receiver_signature: true,
      zatca_invoice_type: null,
      buyer_building_number: null,
      buyer_street: null,
      buyer_district: null,
      buyer_city: null,
      buyer_postal_code: null,
      print_copy: false,
      created_at: now,
      pdf_files: {},
    },
    customer: {
      name: 'Arabian Desert Company Ltd',
      name_ar: 'شركة الصحراء العربية المحدودة',
      vat_number: '300000000000999',
      address: 'Dammam, Saudi Arabia',
      phone: '+966575155375',
      email: 'buyer@example.com',
    },
    lines: lines.map((line) => ({
      ...line,
      discount: 0,
      line_total: Math.round((line.quantity * line.unit_price * (1 + line.vat_rate / 100)) * 100) / 100,
      unit: 'PCS',
      vat_category: 'standard',
      vat_reason: null,
    })),
    settings: profile,
    salesman: { id: 's1', name: 'Abdul Azeez', phone: '+966553310915' },
    prepared_by: { name: 'Abdul Azeez', email: '' },
    payments: { total: 0, count: 0 },
    language: 'en',
    source: {},
  }
}

const samples: Array<[string, Payload]> = [
  ['invoice', payload('invoice', 'S1306', [{ description: '300W APPLE YF 6500K PLATO', quantity: 30, unit_price: 53, vat_rate: 15 }], fullProfile)],
  ['quotation', payload('quotation', 'QU1061', [{ description: 'Complete lighting package', quantity: 4, unit_price: 50, vat_rate: 15 }], fullProfile)],
  ['arabian-desert-quotation', payload('quotation', 'QU1062', [
    { description: '300W APPLE YF 6500K PLATO', quantity: 4, unit_price: 50, vat_rate: 15 },
    { description: '400W APPLE YF 6500K PLATO', quantity: 9, unit_price: 75, vat_rate: 15 },
  ], fullProfile)],
  ['empty-profile-quotation', payload('quotation', 'QT-0001', [{ description: 'Sample line', quantity: 1, unit_price: 100, vat_rate: 15 }], emptyProfile)],
  ['many-lines-invoice', payload('invoice', 'S1307', Array.from({ length: 25 }, (_, index) => ({
    description: `Installation item ${index + 1}`,
    quantity: index + 1,
    unit_price: 100 + index,
    vat_rate: 15,
  })), fullProfile)],
  ['multipage-invoice', payload('invoice', 'S1308', Array.from({ length: 45 }, (_, index) => ({
    description: `Installation item ${index + 1}`,
    quantity: 1,
    unit_price: 100 + index,
    vat_rate: 15,
  })), fullProfile)],
]

for (const [name, data] of samples) {
  const definition = buildDefinition(data, null, null, null)
  const output = pdfmake.createPdf(definition, {})
  const bytes = new Uint8Array(await output.getBuffer())
  await Deno.writeFile(`docs/pdf-samples/${name}.pdf`, bytes)
  console.log(`rendered ${name}.pdf`)
}

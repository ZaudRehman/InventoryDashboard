// Shared rendering helpers for the document PDF function.

import PdfMakePackage from 'npm:pdfmake@0.3.15'
import QrCodePackage from 'npm:qrcode@1.5.4'
import {
  NOTO_SANS_ARABIC_BOLD_BASE64,
  NOTO_SANS_ARABIC_REGULAR_BASE64,
  ROBOTO_ITALIC_BASE64,
  ROBOTO_MEDIUM_BASE64,
  ROBOTO_MEDIUM_ITALIC_BASE64,
  ROBOTO_REGULAR_BASE64,
} from './fonts.ts'

export type Language = 'en' | 'ar'

export type PayloadLine = {
  description: string
  quantity: number
  unit_price: number
  discount: number
  vat_rate: number
  line_total: number
  unit: string
  vat_category?: string | null
  vat_reason?: string | null
  image_data_url?: string | null
}

export type Payload = {
  document: {
    id: string
    type: 'invoice' | 'quotation' | 'credit_note'
    number: string
    status: string
    print_copy?: boolean
    seller_snapshot?: Record<string, unknown> | null
    issue_date: string
    due_date: string | null
    valid_until: string | null
    currency: string
    subtotal: number
    discount: number
    vat_amount: number
    total: number
    notes: string | null
    terms: string | null
    do_no: string | null
    lpo_no: string | null
    remarks: string | null
    zatca_qr: boolean
    number_user_defined?: boolean | null
    show_photos?: boolean
    bank_box: boolean | null
    receiver_signature: boolean | null
    zatca_invoice_type?: string | null
    buyer_building_number?: string | null
    buyer_street?: string | null
    buyer_district?: string | null
    buyer_city?: string | null
    buyer_postal_code?: string | null
    created_at: string
    pdf_files: Record<string, { path: string; hash: string }>
  }
  customer: {
    name: string
    name_ar: string | null
    vat_number: string | null
    address: string | null
    phone: string | null
    email: string | null
  }
  lines: PayloadLine[]
  settings: {
    company_name: string | null
    company_name_ar: string | null
    address: string | null
    address_ar?: string | null
    tagline_ar?: string | null
    vat_number: string | null
    commercial_registration: string | null
    logo_path: string | null
    bank_details: string | null
    terms: string | null
    currency: string
    zatca_enabled: boolean
    landline: string | null
    mobile: string | null
    email: string | null
    website: string | null
    bank_account_name: string | null
    bank_name: string | null
    iban: string | null
    swift: string | null
    watermark_enabled: boolean
    brand_tagline: string | null
    watermark_text: string | null
    watermark_path: string | null
    whatsapp_payment_line?: string | null
    whatsapp_delivery_line?: string | null
    quantity_decimals: number | null
    page_border: boolean
    table_min_height: boolean
    arabic_header_digits: boolean
    receiver_signature: boolean
    qr_size_mm: number | null
    zatca_mode?: string | null
    zatca_invoice_type?: string | null
    seller_building_number?: string | null
    seller_street?: string | null
    seller_district?: string | null
    seller_city?: string | null
    seller_postal_code?: string | null
  }
  salesman: {
    id: string
    name: string
    phone: string | null
  } | null
  prepared_by: { name: string; email: string | null }
  payments: { total: number; count: number }
  language: Language
  source: Record<string, unknown>
}

export type RequestBody = {
  documentId?: string
  language?: string
  mode?: 'download' | 'share'
  expiresIn?: number
}

export const RENDERER_VERSION = '2'
export const MAX_LINES = 500

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export const pdfmake: any = (PdfMakePackage as any).default ?? PdfMakePackage
export const QRCode: any = (QrCodePackage as any).default ?? QrCodePackage

const labels = {
  en: {
    invoice: 'TAX INVOICE',
    quotation: 'QUOTATION',
    creditNote: 'CREDIT NOTE',
    number: 'No.',
    refNo: 'Ref No',
    invoiceNo: 'Invoice No',
    date: 'Invoice Date',
    quotationDate: 'Date',
    dueDate: 'Due date',
    validTo: 'Valid to',
    doNo: 'DO No',
    lpoNo: 'LPO No',
    salesman: 'Salesman',
    status: 'Status',
    invoiceTo: 'INVOICE TO',
    billTo: 'BILL TO',
    quoteFor: 'QUOTE FOR',
    to: 'To:',
    quotationNo: 'Quotation No',
    quoteNote: 'PRICES HELD UNTIL VALIDITY DATE',
    name: 'Name',
    sl: 'SL',
    description: 'DESCRIPTION',
    unit: 'UNIT',
    qty: 'QTY',
    rate: 'RATE',
    vatNumber: 'VAT No',
    vat: 'VAT %',
    taxable: 'TAXABLE',
    taxAmt: 'TAX AMT',
    amount: 'TOTAL',
    taxableAmount: 'Taxable Amount',
    taxAmount: 'Tax Amount',
    netAmount: 'Net Amount',
    totalQty: 'Total Qty',
    amountWords: 'Amount in words',
    remarks: 'Remarks',
    authorised: 'Issued By',
    preparedBy: 'Prepared by',
    receiverSignature: "Receiver's Signature",
    printedAt: 'Printed At',
    page: 'Page',
    tel: 'Tel',
    mobile: 'Mobile',
    emailAddress: 'Email',
    website: 'Web',
    terms: 'Terms and conditions',
    bank: 'Bank details',
    acceptedBy: 'Accepted by',
    signature: 'Signature',
    stamp: 'Stamp',
    acceptanceDate: 'Date',
    accountName: 'Account name',
    bankName: 'Bank',
    iban: 'IBAN',
    swift: 'SWIFT',
    note: 'GOODS DELIVERED FROM DAMMAM INVENTORY',
    draft: 'Draft',
    issued: 'Issued',
    paidStatus: 'Paid',
    partPaid: 'Part paid',
    void: 'Void',
    sent: 'Sent',
    accepted: 'Accepted',
    rejected: 'Rejected',
    expired: 'Expired',
    watermarkDraft: 'DRAFT',
    watermarkVoid: 'VOID',
    watermarkCopy: 'COPY',
  },
  ar: {
    invoice: 'فاتورة ضريبية',
    quotation: 'عرض سعر',
    creditNote: 'إشعار دائن',
    number: 'الرقم',
    refNo: 'رقم المرجع',
    invoiceNo: 'رقم الفاتورة',
    date: 'تاريخ الفاتورة',
    quotationDate: 'التاريخ',
    dueDate: 'تاريخ الاستحقاق',
    validTo: 'صالح حتى',
    doNo: 'رقم DO',
    lpoNo: 'رقم LPO',
    salesman: 'بائع',
    status: 'الحالة',
    invoiceTo: 'إلى العميل',
    billTo: 'فاتورة إلى',
    quoteFor: 'عرض سعر إلى',
    to: 'إلى:',
    quotationNo: 'رقم عرض السعر',
    quoteNote: 'الأسعار سارية حتى تاريخ الانتهاء',
    name: 'الاسم',
    sl: 'رقم',
    description: 'الوصف',
    unit: 'الوحدة',
    qty: 'الكمية',
    rate: 'السعر',
    vatNumber: 'الرقم الضريبي',
    vat: 'نسبة الضريبة',
    taxable: 'الخاضع',
    taxAmt: 'الضريبة',
    amount: 'الإجمالي',
    taxableAmount: 'المبلغ الخاضع',
    taxAmount: 'مبلغ الضريبة',
    netAmount: 'الصافي',
    totalQty: 'إجمالي الكمية',
    amountWords: 'المبلغ كتابةً',
    remarks: 'ملاحظات',
    authorised: 'أصدر بواسطة',
    preparedBy: 'أعدّ بواسطة',
    receiverSignature: 'توقيع المستلم',
    printedAt: 'وقت الطباعة',
    page: 'صفحة',
    tel: 'الهاتف',
    mobile: 'الجوال',
    emailAddress: 'البريد الإلكتروني',
    website: 'الموقع',
    terms: 'الشروط والأحكام',
    bank: 'البيانات البنكية',
    acceptedBy: 'استلم من',
    signature: 'التوقيع',
    stamp: 'الختم',
    acceptanceDate: 'التاريخ',
    accountName: 'اسم الحساب',
    bankName: 'البنك',
    iban: 'الآيبان',
    swift: 'السويفت',
    note: 'البضائع تُسلّم من مخزون الدمام',
    draft: 'مسودة',
    issued: 'صادرة',
    paidStatus: 'مدفوعة',
    partPaid: 'مدفوعة جزئياً',
    void: 'ملغاة',
    sent: 'مرسلة',
    accepted: 'مقبولة',
    rejected: 'مرفوضة',
    expired: 'منتهية',
    watermarkDraft: 'مسودة',
    watermarkVoid: 'ملغاة',
    watermarkCopy: 'نسخة',
  },
} as const

const statusKeys: Record<string, keyof typeof labels.en> = {
  draft: 'draft',
  issued: 'issued',
  paid: 'paidStatus',
  part_paid: 'partPaid',
  void: 'void',
  sent: 'sent',
  accepted: 'accepted',
  rejected: 'rejected',
  expired: 'expired',
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

export async function loadFonts(): Promise<void> {
  const regular = base64ToBytes(NOTO_SANS_ARABIC_REGULAR_BASE64)
  const bold = base64ToBytes(NOTO_SANS_ARABIC_BOLD_BASE64)
  pdfmake.sharedVirtualfs.writeFileSync('NotoArabic-Regular.ttf', regular)
  pdfmake.sharedVirtualfs.writeFileSync('NotoArabic-Bold.ttf', bold)
  pdfmake.sharedVirtualfs.writeFileSync('Roboto-Regular.ttf', base64ToBytes(ROBOTO_REGULAR_BASE64))
  pdfmake.sharedVirtualfs.writeFileSync('Roboto-Medium.ttf', base64ToBytes(ROBOTO_MEDIUM_BASE64))
  pdfmake.sharedVirtualfs.writeFileSync('Roboto-Italic.ttf', base64ToBytes(ROBOTO_ITALIC_BASE64))
  pdfmake.sharedVirtualfs.writeFileSync('Roboto-MediumItalic.ttf', base64ToBytes(ROBOTO_MEDIUM_ITALIC_BASE64))
  pdfmake.fonts = {
    Roboto: {
      normal: 'Roboto-Regular.ttf',
      bold: 'Roboto-Medium.ttf',
      italics: 'Roboto-Italic.ttf',
      bolditalics: 'Roboto-MediumItalic.ttf',
    },
    NotoArabic: {
      normal: 'NotoArabic-Regular.ttf',
      bold: 'NotoArabic-Bold.ttf',
      italics: 'NotoArabic-Regular.ttf',
      bolditalics: 'NotoArabic-Bold.ttf',
    },
  }
  pdfmake.setUrlAccessPolicy(() => false)
  pdfmake.setLocalAccessPolicy(() => false)
}

export function zatcaQr(input: {
  sellerName: string
  vatNumber: string
  timestamp: string
  total: number
  vatAmount: number
}): string {
  const tags: Array<[number, string]> = [
    [1, input.sellerName],
    [2, input.vatNumber],
    [3, input.timestamp],
    [4, input.total.toFixed(2)],
    [5, input.vatAmount.toFixed(2)],
  ]
  const bytes: number[] = []
  for (const [tag, value] of tags) {
    const encoded = new TextEncoder().encode(value)
    if (encoded.length > 255) throw new Error('ZATCA field too long')
    bytes.push(tag, encoded.length, ...encoded)
  }
  return bytesToBase64(new Uint8Array(bytes))
}

function money(value: number): string {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'SAR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)
}

function tableMoney(value: number): string {
  return new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)
}

function date(value: string | null, language: Language): string {
  if (!value) return '-'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '-'
  const day = String(parsed.getUTCDate()).padStart(2, '0')
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][parsed.getUTCMonth()] ?? 'Jan'
  const year = parsed.getUTCFullYear()
  return `${day}-${month}-${year}`
}

function printedAtTime(language: Language): string {
  return new Intl.DateTimeFormat(
    language === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB',
    { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Riyadh' },
  ).format(new Date())
}

export function clean(value: string | null | undefined, fallback = '-'): string {
  const trimmed = (value ?? '').trim()
  return trimmed === '' ? fallback : trimmed
}

// Empty output for null, blank and placeholder values.
export function blank(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim()
  return trimmed === '' || trimmed === '-' ? '' : trimmed
}

const ARABIC_TEXT = /[\u0600-\u06FF]/

/** Use a Latin font for extractable text and Noto only for Arabic runs. */
function applyFonts(node: unknown): void {
  if (Array.isArray(node)) {
    node.forEach(applyFonts)
    return
  }
  if (!node || typeof node !== 'object') return
  const record = node as Record<string, unknown>
  if (typeof record.text === 'string' && record.font === undefined) {
    record.font = ARABIC_TEXT.test(record.text) ? 'NotoArabic' : 'Roboto'
  }
  for (const value of Object.values(record)) {
    if (value && typeof value === 'object') applyFonts(value)
  }
}

function draftValue(value: string | null | undefined, label: string, isDraft: boolean): string {
  const present = blank(value)
  if (present) return present
  return isDraft ? `[${label} not set]` : ''
}

function arabicDraftValue(value: string | null | undefined, _label: string, _isDraft: boolean): string {
  return blank(value)
}

function rtlWrap(value: string): string {
  return `\u2068${value}\u2069`
}

function ltrWrap(value: string): string {
  return `\u2066${value}\u2069`
}

function arabicDigits(value: string): string {
  return value.replace(/[0-9]/g, (digit) => String.fromCharCode(0x0660 + Number(digit)))
}

function structuredAddress(
  parts: Array<string | null | undefined>,
  fallback: string | null | undefined,
): string {
  const values = parts.map(blank).filter((part) => part !== '')
  return values.length > 0 ? values.join(', ') : blank(fallback)
}

function quantityText(value: number, decimals: number): string {
  const safe = Math.min(3, Math.max(0, Math.trunc(Number.isFinite(decimals) ? decimals : 0)))
  return value.toFixed(safe)
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
]
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']

function underThousand(value: number): string {
  const parts: string[] = []
  if (value >= 100) {
    parts.push(`${ONES[Math.floor(value / 100)]} Hundred`)
    value %= 100
  }
  if (value >= 20) {
    parts.push(TENS[Math.floor(value / 10)])
    value %= 10
  }
  if (value > 0) parts.push(ONES[value])
  return parts.join(' ')
}

export function amountInWords(amount: number): string {
  const rounded = Math.round(amount * 100) / 100
  const whole = Math.floor(rounded)
  const cents = Math.round((rounded - whole) * 100)
  const billions = Math.floor(whole / 1_000_000_000)
  const millions = Math.floor((whole % 1_000_000_000) / 1_000_000)
  const thousands = Math.floor((whole % 1_000_000) / 1_000)
  const remainder = whole % 1_000
  const groups: string[] = []
  if (billions) groups.push(`${underThousand(billions)} Billion`)
  if (millions) groups.push(`${underThousand(millions)} Million`)
  if (thousands) groups.push(`${underThousand(thousands)} Thousand`)
  if (remainder) groups.push(underThousand(remainder))
  if (groups.length === 0) groups.push('Zero')
  const unit = whole === 1 ? 'Riyal' : 'Riyals'
  let words = groups[0] ?? 'Zero'
  if (groups.length > 1) {
    words = `${groups.slice(0, -1).join(' ')} and ${groups[groups.length - 1]}`
  }
  const riyalPart = `${words} ${unit}`
  if (cents === 0) return `${riyalPart} Only`
  const halalaUnit = cents === 1 ? 'Halala' : 'Halalas'
  return `${riyalPart} and ${underThousand(cents)} ${halalaUnit} Only`
}

function bilingual(en: string, ar: string, fontSize = 8): any {
  return {
    stack: [
      { text: en, bold: true, fontSize, noWrap: true },
      { text: ar, font: 'NotoArabic', fontSize: fontSize - 2, color: '#5f584d', noWrap: true },
    ],
    alignment: 'center',
    margin: [0, 1, 0, 1],
  }
}

function arabicRuns(value: string): any[] {
  const words = value.split(' ')
  return words.flatMap((word, index) => [
    { text: word, font: 'NotoArabic' },
    ...(index < words.length - 1 ? [{ text: ' ', font: 'NotoArabic' }] : []),
  ])
}

export function buildDefinition(
  payload: Payload,
  logoDataUrl: string | null,
  qrDataUrl: string | null,
  watermarkDataUrl: string | null,
) {
  const t = labels[payload.language]
  const doc = payload.document
  const customer = payload.customer
  const settings = payload.settings
  const rtl = payload.language === 'ar'
  const align = rtl ? 'right' : 'left'
  const statusLabel = statusKeys[doc.status] ? t[statusKeys[doc.status]!] : doc.status
  const isInvoice = doc.type === 'invoice'
  const isCreditNote = doc.type === 'credit_note'
  const title = isCreditNote ? t.creditNote : isInvoice ? t.invoice : t.quotation
  const arabicTitle = isCreditNote ? labels.ar.creditNote : isInvoice ? labels.ar.invoice : labels.ar.quotation
  const sellerNameEn = blank(settings.company_name) || blank(settings.company_name_ar)
  const sellerNameAr = blank(settings.company_name_ar) || blank(settings.company_name)
  const sellerName = rtl ? sellerNameAr : sellerNameEn
  const brandName = sellerNameEn
  const numberLabel = isInvoice ? t.invoiceNo : isCreditNote ? t.number : t.quotationNo
  const dateLabel = isInvoice ? t.date : t.quotationDate

  const sellerAddress = structuredAddress(
    [
      settings.seller_building_number,
      settings.seller_street,
      settings.seller_district,
      settings.seller_city,
      settings.seller_postal_code,
    ],
    settings.address,
  )
  const sellerAddressAr = blank(settings.address_ar)
  const sellerTaglineAr = blank(settings.tagline_ar)
  const buyerAddress = structuredAddress(
    [
      doc.buyer_building_number,
      doc.buyer_street,
      doc.buyer_district,
      doc.buyer_city,
      doc.buyer_postal_code,
    ],
    customer.address,
  )

  const isDraft = doc.status === 'draft'
  const arabicHeaderDigits = settings.arabic_header_digits === true
  const arabicize = (value: string) => (arabicHeaderDigits ? arabicDigits(value) : value)
  const vatText = blank(settings.vat_number)
  const landlineText = blank(settings.landline)
  const mobileText = blank(settings.mobile)
  const emailText = blank(settings.email)
  const websiteText = blank(settings.website)
  const headerVat = vatText ? `${t.vatNumber}: ${arabicize(vatText)}` : ''
  const headerLandline = arabicize(landlineText)
  const headerMobile = arabicize(mobileText)

  const qrSizeMm = Number(settings.qr_size_mm)
  const qrWidth = Number.isFinite(qrSizeMm) && qrSizeMm > 0 ? (qrSizeMm * 72) / 25.4 : 55

  const headerBlock = {
    columns: [
      {
        width: '*',
        stack: [
          { text: draftValue(sellerName, 'Company name', isDraft), fontSize: 11, bold: true },
          { text: draftValue(sellerAddress, 'Address', isDraft), fontSize: 7 },
          {
            text: vatText
              ? `${t.vatNumber}: ${vatText}`
              : draftValue('', 'VAT number', isDraft),
            fontSize: 7,
          },
          landlineText
            ? {
                text: [
                  { text: `${t.tel}: `, font: 'Roboto' },
                  { text: ltrWrap(headerLandline), font: 'Roboto' },
                ],
                fontSize: 7,
              }
            : { text: draftValue('', 'Landline', isDraft), fontSize: 7 },
          mobileText
            ? {
                text: [
                  { text: `${t.mobile}: `, font: 'Roboto' },
                  { text: ltrWrap(headerMobile), font: 'Roboto' },
                ],
                fontSize: 7,
              }
            : { text: draftValue('', 'Mobile', isDraft), fontSize: 7 },
          emailText
            ? {
                text: [
                  { text: `${t.emailAddress}: `, font: 'Roboto' },
                  { text: ltrWrap(emailText), font: 'Roboto' },
                ],
                fontSize: 7,
              }
            : { text: '', fontSize: 7 },
          websiteText
            ? {
                text: [
                  { text: `${t.website}: `, font: 'Roboto' },
                  { text: ltrWrap(websiteText), font: 'Roboto' },
                ],
                fontSize: 7,
              }
            : { text: '', fontSize: 7 },
        ],
      },
      {
        width: 120,
        stack: [
          ...(logoDataUrl
            ? [{ image: logoDataUrl, width: 70, alignment: 'center' as const }]
            : [{ text: '[Logo not set]', fontSize: 7, alignment: 'center' as const, color: '#b8860b' }]),
          ...(blank(settings.brand_tagline)
            ? [{ text: blank(settings.brand_tagline), fontSize: 6, alignment: 'center' as const, color: '#5f584d' }]
            : []),
          ...(qrDataUrl ? [{ image: qrDataUrl, width: qrWidth, alignment: 'center' as const, margin: [0, 3, 0, 0] }] : []),
        ],
      },
      {
        width: '*',
        stack: [
          {
            text: arabicRuns(sellerNameAr || '[اسم الشركة]'),
            fontSize: 12,
            bold: true,
            alignment: 'right',
            color: sellerNameAr ? '#1b1a17' : '#b8860b',
          },
          {
            text: arabicRuns(sellerAddressAr || '[العنوان غير محدد]'),
            fontSize: 8.5,
            alignment: 'right',
            color: sellerAddressAr ? '#1b1a17' : '#b8860b',
          },
          ...(sellerTaglineAr
            ? [{
                text: arabicRuns(sellerTaglineAr),
                fontSize: 7.5,
                alignment: 'right',
                color: '#5f584d',
              }]
            : []),
          vatText
            ? {
                text: [
                  { text: 'الرقم', font: 'NotoArabic' },
                  { text: ' ', font: 'NotoArabic' },
                  { text: 'الضريبي', font: 'NotoArabic' },
                  { text: ' : ', font: 'Roboto' },
                  { text: ltrWrap(arabicize(vatText)), font: arabicHeaderDigits ? 'NotoArabic' : 'Roboto' },
                ],
                fontSize: 8.5,
                alignment: 'right',
              }
            : { text: '', fontSize: 8.5 },
          landlineText
            ? {
                text: [
                  { text: `${labels.ar.tel} : `, font: 'NotoArabic' },
                  { text: ltrWrap(headerLandline), font: 'Roboto' },
                ],
                fontSize: 8.5,
                alignment: 'right',
              }
            : { text: '', fontSize: 8.5 },
          mobileText
            ? {
                text: [
                  { text: `${labels.ar.mobile} : `, font: 'NotoArabic' },
                  { text: ltrWrap(headerMobile), font: 'Roboto' },
                ],
                fontSize: 8.5,
                alignment: 'right',
              }
            : { text: '', fontSize: 8.5 },
          emailText
            ? {
                text: [
                  { text: `${labels.ar.emailAddress} : `, font: 'NotoArabic' },
                  { text: ltrWrap(emailText), font: 'Roboto' },
                ],
                fontSize: 8.5,
                alignment: 'right',
              }
            : { text: '', fontSize: 8.5 },
        ],
      },
    ],
    margin: [0, 0, 0, 8],
  }

  const titleBar = {
    stack: [
      {
        canvas: [{ type: 'line', x1: 0, y1: 0, x2: 523, y2: 0, lineWidth: 0.5, lineColor: '#c9c0ae' }],
      },
      {
        text: [
          { text: title, font: 'Roboto' },
          { text: ' | ', font: 'Roboto' },
          ...arabicRuns(arabicTitle),
        ],
        fontSize: 11,
        bold: true,
        alignment: 'center',
        margin: [0, 4, 0, 4],
      },
      {
        canvas: [{ type: 'line', x1: 0, y1: 0, x2: 523, y2: 0, lineWidth: 0.5, lineColor: '#c9c0ae' }],
      },
    ],
    margin: [0, 0, 0, 10],
  }

  const customerName = rtl
    ? blank(customer.name_ar) || blank(customer.name)
    : blank(customer.name) || blank(customer.name_ar)
  const customerVat = blank(customer.vat_number)
  const customerPhone = blank(customer.phone)
  const buyerDigits = (value: string) => (rtl && arabicHeaderDigits ? arabicDigits(value) : value)
  const referenceRows = [
    { label: numberLabel, value: blank(doc.number) },
    { label: dateLabel, value: blank(date(doc.issue_date, payload.language)) },
    ...(isInvoice
      ? [
          { label: t.doNo, value: blank(doc.do_no) },
          { label: t.lpoNo, value: blank(doc.lpo_no) },
        ]
      : [{ label: t.validTo, value: blank(date(doc.valid_until, payload.language)) }]),
    { label: t.salesman, value: blank(payload.salesman?.name) },
  ]

  const band = {
    columns: [
      {
        width: '50%',
        stack: [
          { text: isInvoice ? t.billTo : t.quoteFor, fontSize: 8, bold: true },
          { text: customerName, fontSize: 10, bold: true },
          { text: buyerAddress, fontSize: 7 },
          customerVat
            ? { text: `${t.vatNumber}: ${buyerDigits(customerVat)}`, fontSize: 7 }
            : { text: '', fontSize: 7 },
          customerPhone
            ? { text: `${t.mobile}: ${buyerDigits(customerPhone)}`, fontSize: 7 }
            : { text: '', fontSize: 7 },
        ],
      },
      {
        width: '50%',
        stack: referenceRows.map((row) => ({
          columns: [
            { text: row.label, fontSize: 7, color: '#5f584d', width: 90 },
            { text: row.value, fontSize: 7, bold: true },
          ],
          alignment: 'right' as const,
          margin: [0, 0, 0, 2],
        })),
      },
    ],
    margin: [0, 0, 0, 10],
  }

  const tableHeader = [
    bilingual(t.sl, labels.ar.sl),
    bilingual(t.description, labels.ar.description),
    bilingual(t.unit, labels.ar.unit),
    bilingual(t.qty, labels.ar.qty),
    bilingual(`${t.rate} (${settings.currency})`, labels.ar.rate),
    bilingual(t.vat, labels.ar.vat),
    bilingual(t.taxable, labels.ar.taxable),
    bilingual(t.taxAmt, labels.ar.taxAmt),
    bilingual(t.amount, labels.ar.amount),
  ]

  const tableBody: any[][] = [tableHeader]
  const showLinePhotos = doc.type === 'quotation'
    && doc.show_photos === true
    && payload.lines.some((line) => Boolean(line.image_data_url))
  const qtyDecimals = Number(settings.quantity_decimals)
  let totalQty = 0
  let linesTaxable = 0
  let linesTax = 0
  let linesTotal = 0
  for (const line of payload.lines) {
    const taxable = line.quantity * line.unit_price - line.discount
    const tax = (taxable * line.vat_rate) / 100
    const total = taxable + tax
    totalQty += line.quantity
    linesTaxable += taxable
    linesTax += tax
    linesTotal += total
    const reasonCategory = blank(line.vat_category)
    const reason = (reasonCategory === 'zero_rated' || reasonCategory === 'exempt')
      ? blank(line.vat_reason)
      : ''
    const descriptionParts: any[] = [{ text: clean(line.description), fontSize: 7 }]
    if (reason) {
      descriptionParts.push({
        text: `(${reason})`,
        fontSize: 6,
        color: '#5f584d',
        margin: [0, 1, 0, 0],
      })
    }
    if (showLinePhotos && line.image_data_url) {
      descriptionParts.push({
        image: line.image_data_url,
        width: 28,
        alignment: 'left',
        margin: [0, 2, 0, 0],
      })
    }
    const descriptionCell = descriptionParts.length > 1 ? { stack: descriptionParts } : descriptionParts[0]
    tableBody.push([
      { text: String(tableBody.length), fontSize: 7, alignment: 'center', noWrap: true },
      descriptionCell,
      { text: clean(line.unit, 'PCS'), fontSize: 7 },
      { text: quantityText(line.quantity, qtyDecimals), fontSize: 7, alignment: 'right', noWrap: true },
      { text: tableMoney(line.unit_price), fontSize: 7, alignment: 'right', noWrap: true },
      { text: `${line.vat_rate}%`, fontSize: 7, alignment: 'right', noWrap: true },
      { text: tableMoney(taxable), fontSize: 7, alignment: 'right', noWrap: true },
      { text: tableMoney(tax), fontSize: 7, alignment: 'right', noWrap: true },
      { text: tableMoney(total), fontSize: 7, alignment: 'right', noWrap: true },
    ])
  }

  const printedTaxable = Math.round(linesTaxable * 100) / 100
  const printedTax = Math.round(linesTax * 100) / 100
  const printedTotal = Math.round(linesTotal * 100) / 100
  const storedTaxable = Number(doc.subtotal) - Number(doc.discount)
  if (
    Math.abs(printedTaxable - storedTaxable) > 0.02
    || Math.abs(printedTax - Number(doc.vat_amount)) > 0.02
    || Math.abs(printedTotal - Number(doc.total)) > 0.02
  ) {
    throw new Error('Document totals do not match the printed lines')
  }

  // Keep a minimum table height on short documents so the vertical rules reach a fixed bottom.
  // Long documents keep their normal pagination because no filler row is added.
  let tableHeights: Array<number | undefined> | undefined
  if (settings.table_min_height === true || isDraft) {
    const approximateRowHeight = 12
    const minimumTableHeight = doc.type === 'quotation' ? 245 : 235
    const currentHeight = tableBody.length * approximateRowHeight
    if (currentHeight < minimumTableHeight) {
      tableBody.push(Array.from({ length: 9 }, () => ({ text: '' })))
      tableHeights = tableBody.map((_, index) => (
        index === tableBody.length - 1 ? minimumTableHeight - currentHeight : undefined
      ))
    }
  }

  const totalsRows: any[][] = [
    [
      { text: t.totalQty, fontSize: 8, bold: true, margin: [4, 2, 4, 2] },
      { text: String(totalQty), fontSize: 8, bold: true, alignment: 'right', margin: [4, 2, 4, 2] },
    ],
    [
      { text: t.taxableAmount, fontSize: 8, margin: [4, 2, 4, 2] },
      { text: money(printedTaxable), fontSize: 8, alignment: 'right', margin: [4, 2, 4, 2] },
    ],
    [
      { text: t.taxAmount, fontSize: 8, margin: [4, 2, 4, 2] },
      { text: money(printedTax), fontSize: 8, alignment: 'right', margin: [4, 2, 4, 2] },
    ],
    [
      { text: t.netAmount, fontSize: 9, bold: true, margin: [4, 3, 4, 3] },
      { text: money(printedTotal), fontSize: 9, bold: true, alignment: 'right', margin: [4, 3, 4, 3] },
    ],
  ]
  const totalsBlock = {
    columns: [
      { width: '*', text: '' },
      {
        width: 230,
        table: {
          widths: ['*', 92],
          body: totalsRows,
        },
        layout: {
          hLineWidth: (index: number) => index === 0 || index === totalsRows.length ? 0.6 : 0.4,
          vLineWidth: (index: number) => index === 0 || index === 1 ? 0.6 : 0,
          hLineColor: () => '#c9c0ae',
          vLineColor: () => '#c9c0ae',
          fillColor: (index: number) => index === totalsRows.length - 1 ? '#f5f1e8' : null,
        },
        margin: [0, 6, 0, 0],
      },
    ],
  }

  const remarks = blank(doc.remarks) || blank(doc.notes)
  const remarksBlock = {
    stack: [
      { text: t.remarks, fontSize: 8, bold: true },
      { text: remarks, fontSize: 7 },
      { text: amountInWords(printedTotal), fontSize: 8, margin: [0, 4, 0, 0] },
    ],
  }

  const showReceiverSignature = doc.type === 'invoice'
    && (doc.receiver_signature === true || settings.receiver_signature === true)
  const showAcceptanceBox = doc.type === 'quotation'
  const preparedByName = blank(payload.prepared_by?.name)
  const authorisedCell = {
    stack: [
      ...(preparedByName
        ? [{ text: `${t.preparedBy}: ${preparedByName}`, fontSize: 7, color: '#5f584d' }]
        : []),
      {
        text: t.authorised,
        fontSize: 8,
        bold: true,
        margin: [0, preparedByName ? 10 : 0, 0, 0],
      },
      { text: '____________________________', fontSize: 8, margin: [0, 10, 0, 0] },
      { text: `${t.name}: ____________________`, fontSize: 7, color: '#5f584d', margin: [0, 4, 0, 0] },
    ],
    margin: [6, 6, 6, 6],
  }
  const signatureCells: any[][] = showAcceptanceBox
    ? [[
        authorisedCell,
        {
          stack: [
            { text: t.acceptedBy, fontSize: 8, bold: true },
            { text: `${t.signature}: _______________`, fontSize: 7, margin: [0, 7, 0, 0] },
            { text: `${t.stamp}: _______________`, fontSize: 7, margin: [0, 7, 0, 0] },
            { text: `${t.acceptanceDate}: _______________`, fontSize: 7, margin: [0, 7, 0, 0] },
          ],
          margin: [6, 6, 6, 6],
        },
      ]]
    : showReceiverSignature
      ? [[
          authorisedCell,
          {
            stack: [
              { text: t.receiverSignature, fontSize: 8, bold: true },
              { text: '____________________________', fontSize: 8, margin: [0, 10, 0, 0] },
              { text: `${t.name}: ____________________`, fontSize: 7, color: '#5f584d', margin: [0, 4, 0, 0] },
            ],
            margin: [6, 6, 6, 6],
          },
        ]]
      : [[authorisedCell]]
  const signature = {
    table: {
      widths: showAcceptanceBox || showReceiverSignature ? ['50%', '50%'] : ['100%'],
      body: signatureCells,
    },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
      hLineColor: () => '#c9c0ae',
      vLineColor: () => '#c9c0ae',
    },
    margin: [0, 12, 0, 0],
  }

  const structuredBank = [
    settings.bank_account_name,
    settings.bank_name,
    settings.iban,
    settings.swift,
  ].some((field) => blank(field) !== '')
  const legacyBank = blank(settings.bank_details)
  const hasBankDetails = structuredBank || legacyBank !== ''
  const bankBox = doc.bank_box === true && hasBankDetails
    ? {
        stack: [
          { text: t.bank, fontSize: 8, bold: true, margin: [0, 10, 0, 0] },
          {
            table: {
              widths: ['27%', '17%', '36%', '20%'],
              body: [
                [
                  { text: t.accountName, fontSize: 7, bold: true, noWrap: true },
                  { text: t.bankName, fontSize: 7, bold: true, noWrap: true },
                  { text: t.iban, fontSize: 7, bold: true, noWrap: true },
                  { text: t.swift, fontSize: 7, bold: true, noWrap: true },
                ],
                [
                  { text: blank(settings.bank_account_name), fontSize: 7, noWrap: true },
                  { text: blank(settings.bank_name), fontSize: 7, noWrap: true },
                  { text: blank(settings.iban), fontSize: 6.5, noWrap: true },
                  { text: blank(settings.swift), fontSize: 7, noWrap: true },
                ],
              ],
            },
            layout: {
              hLineWidth: () => 0.5,
              vLineWidth: () => 0.5,
              hLineColor: () => '#c9c0ae',
              vLineColor: () => '#c9c0ae',
            },
          },
          ...(!structuredBank && legacyBank ? [{ text: legacyBank, fontSize: 7 }] : []),
        ],
      }
    : null

  const termsText = blank(doc.terms) || blank(settings.terms)
  const termsCell = {
    stack: termsText
      ? [
          { text: t.terms, fontSize: 8, bold: true, margin: [0, 0, 0, 0] },
          { text: termsText, fontSize: 7, margin: [0, 4, 0, 0] },
        ]
      : [],
    margin: [8, 0, 0, 0],
  }
  const bankTerms = {
    table: {
      widths: bankBox ? ['55%', '45%'] : ['100%'],
      body: bankBox
        ? [[{ stack: [bankBox], margin: [0, 0, 8, 0] }, termsCell]]
        : [[termsCell]],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (index: number) => (bankBox && index === 1 ? 0.5 : 0),
      hLineColor: () => '#c9c0ae',
      vLineColor: () => '#c9c0ae',
    },
    margin: [0, 8, 0, 0],
  }

  const deliveryLine = isInvoice
    ? (blank(settings.whatsapp_delivery_line) || t.note)
    : t.quoteNote
  const footer = (currentPage: number, pageCount: number): any => ({
    stack: [
      ...(currentPage === pageCount && deliveryLine
        ? [{
            text: deliveryLine,
            fontSize: 7,
            bold: true,
            alignment: 'center',
            color: '#5f584d',
            margin: [40, 0, 40, 10],
          }]
        : []),
      {
        columns: [
          { text: `${t.printedAt}: ${printedAtTime(payload.language)}`, fontSize: 7, color: '#5f584d' },
          { text: `${t.page} ${currentPage} of ${pageCount}`, fontSize: 7, alignment: 'right', color: '#5f584d' },
        ],
        margin: [40, 0, 40, 18],
      },
    ],
  })

  const content: any[] = [
    titleBar,
    band,
    {
      table: {
        headerRows: 1,
        widths: ['4%', '33%', '6%', '9%', '10%', '8%', '11%', '9%', '10%'],
        body: tableBody,
        ...(tableHeights ? { heights: tableHeights } : {}),
      },
      layout: {
        hLineWidth: (i: number) => (i === 0 || i === 1 ? 1 : 0.4),
        vLineWidth: () => 0.4,
        hLineColor: () => '#c9c0ae',
        vLineColor: () => '#c9c0ae',
        paddingTop: () => 1,
        paddingBottom: () => 1,
      },
    },
    totalsBlock,
    remarksBlock,
    bankTerms,
    signature,
  ]

  // Status watermarks are independent of the brand watermark and follow
  // VOID > COPY > DRAFT precedence so the strongest state wins.
  let statusWatermarkText: string | null = null
  if (doc.status === 'void') {
    statusWatermarkText = t.watermarkVoid
  } else if (doc.print_copy === true) {
    statusWatermarkText = t.watermarkCopy
  } else if (doc.status === 'draft') {
    statusWatermarkText = t.watermarkDraft
  }

  const pageWidth = 595.28
  const pageHeight = 841.89
  const borderInset = 24
  const backgroundItems: any[] = []
  if (statusWatermarkText) {
    backgroundItems.push({
      text: statusWatermarkText,
      fontSize: 100,
      bold: true,
      color: '#8a8a8a',
      opacity: 0.12,
      alignment: 'center',
      rotation: 45,
      margin: [0, 300, 0, 0],
    })
  }
  if (settings.watermark_enabled === true) {
    if (watermarkDataUrl) {
      backgroundItems.push({
        image: watermarkDataUrl,
        width: pageWidth - 2 * borderInset,
        opacity: 0.07,
        alignment: 'center',
        margin: [0, 230, 0, 0],
      })
    } else if (blank(settings.watermark_text) !== '') {
      backgroundItems.push({
        text: blank(settings.watermark_text),
        fontSize: 40,
        bold: true,
        color: '#efe9dd',
        alignment: 'center',
        margin: [0, 260, 0, 0],
      })
    }
  }
  {
    backgroundItems.push({
      canvas: [{
        type: 'rect',
        x: borderInset,
        y: borderInset,
        w: pageWidth - 2 * borderInset,
        h: pageHeight - 2 * borderInset,
        lineWidth: 0.6,
        lineColor: '#1b1a17',
      }],
    })
  }

  const firstPageHeader: any = {
    stack: [headerBlock],
    margin: [40, 20, 40, 0],
  }
  const runningHeader: any = {
    columns: [
      { text: brandName, fontSize: 7, bold: true },
      { text: doc.number, fontSize: 7, alignment: 'center' },
      { text: 'Page 2', fontSize: 7, alignment: 'right' },
    ],
    margin: [40, 20, 40, 0],
  }
  applyFonts(firstPageHeader)
  applyFonts(runningHeader)

  const definition: any = {
    pageSize: 'A4',
    pageMargins: [40, 140, 40, 50],
    header: (currentPage: number) =>
      currentPage === 1
        ? firstPageHeader
        : {
            ...runningHeader,
            columns: [
              runningHeader.columns[0],
              runningHeader.columns[1],
              { ...runningHeader.columns[2], text: `Page ${currentPage}` },
            ],
          },
    ...(backgroundItems.length > 0 ? { background: () => ({ stack: backgroundItems }) } : {}),
    footer,
    content,
    defaultStyle: { font: 'Roboto', fontSize: 8, alignment: align },
    compress: true,
  }
  applyFonts(definition)
  return definition
}

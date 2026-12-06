export type UserRole = 'admin' | 'sales' | 'warehouse' | 'viewer'

export type Profile = {
  id: string
  email: string
  full_name: string | null
  role: UserRole
  is_active: boolean
  disabled_at: string | null
  created_at: string
  updated_at: string
}

export type Salesman = {
  id: string
  name: string
  phone: string | null
  active: boolean
  created_at: string
}

export type ProductColumn = {
  key: string
  label: string
  type: 'text' | 'number' | 'date'
}

export type CustomerOption = Pick<
  Customer,
  'id' | 'name' | 'name_ar' | 'vat_number' | 'phone' | 'email'
>

export type DocumentType = 'invoice' | 'quotation' | 'credit_note'
export type DocumentStatus =
  | 'draft'
  | 'issued'
  | 'paid'
  | 'part_paid'
  | 'void'
  | 'sent'
  | 'accepted'
  | 'rejected'
  | 'expired'
  | 'superseded'
  | 'converted'
export type DeliveryStatus = 'not_delivered' | 'partly_delivered' | 'delivered'
export type PaymentStatus = 'unpaid' | 'part_paid' | 'paid' | 'overpaid' | 'credit_balance'
export type ZatcaStatus =
  | 'not_applicable'
  | 'pending'
  | 'cleared'
  | 'reported'
  | 'rejected'
  | 'warning'
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'dead'
export type PaymentMethod = 'cash' | 'bank_transfer' | 'card' | 'cheque'

export type Customer = {
  id: string
  name: string
  name_ar: string | null
  vat_number: string | null
  address: string | null
  phone: string | null
  email: string | null
  notes: string | null
  is_prospect: boolean
  created_at: string
  updated_at: string
}

export type Document = {
  id: string
  type: DocumentType
  number: string
  status: DocumentStatus
  customer_id: string
  original_document_id: string | null
  parent_document_id: string | null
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
  delivery_status: DeliveryStatus
  delivered_at: string | null
  delivery_remarks: string | null
  payment_status: PaymentStatus
  balance: number
  credit_note_total: number
  refund_due: number
  zatca_status: ZatcaStatus
  print_copy: boolean
  is_current: boolean
  sent_at: string | null
  sent_via: string | null
  accepted_at: string | null
  accepted_note: string | null
  rejected_reason: string | null
  converted_invoice_id: string | null
  source_quotation_id: string | null
  follow_up_at: string | null
  payment_terms: string | null
  delivery_terms: string | null
  request_id: string | null
  seller_snapshot: Record<string, unknown> | null
  number_user_defined: boolean
  do_no: string | null
  lpo_no: string | null
  remarks: string | null
  zatca_qr: boolean
  show_photos: boolean
  bank_box: boolean
  receiver_signature: boolean
  zatca_invoice_type: 'standard' | 'simplified' | null
  buyer_building_number: string | null
  buyer_street: string | null
  buyer_district: string | null
  buyer_city: string | null
  buyer_postal_code: string | null
  salesman_id: string | null
  version: number
  created_by: string | null
  created_at: string
  updated_at: string
}

export type DocumentLine = {
  id: string
  document_id: string
  product_id: string
  description: string
  quantity: number
  unit_price: number
  discount: number
  vat_rate: number
  line_total: number
  unit: string
  vat_category: 'standard' | 'zero_rated' | 'exempt'
  vat_reason: string | null
  image_path?: string | null
}

export type Payment = {
  id: string
  document_id: string
  amount: number
  method: PaymentMethod
  paid_at: string
  reference: string | null
  created_by: string | null
  created_at: string
  is_reversal: boolean
  reversal_of: string | null
  reason: string | null
}

export type Job = {
  id: string
  job_type: 'render_pdf' | 'send_email' | 'zatca_submit'
  document_id: string | null
  payload: Record<string, unknown>
  status: JobStatus
  attempts: number
  max_attempts: number
  next_run_at: string
  last_error: string | null
  locked_by: string | null
  locked_at: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export type DocumentFile = {
  id: string
  document_id: string
  path: string
  kind: 'pdf' | 'po_scan' | 'delivery_proof'
  sha256: string
  size_bytes: number
  created_by: string | null
  created_at: string
}

export type CreditNoteLink = {
  id: string
  credit_note_id: string
  invoice_line_id: string
  quantity: number
  return_to_stock: boolean
  created_at: string
}

export type DocumentSummary = {
  id: string
  type: DocumentType
  number: string
  status: DocumentStatus
  issue_date: string
  total: number
  delivery_status: DeliveryStatus
  payment_status: PaymentStatus
  balance: number
  credit_note_total: number
  refund_due: number
  zatca_status: ZatcaStatus
  lpo_no: string | null
  version: number
  is_current: boolean
  valid_until: string | null
  sent_at: string | null
  follow_up_at: string | null
  converted_invoice_id: string | null
  parent_document_id: string | null
  customer_name: string
  customer_name_ar: string
}

export type QuotationSnapshot = {
  number: string
  status: DocumentStatus
  issue_date: string
  valid_until: string | null
  version: number
  currency: string
  subtotal: number
  discount: number
  vat_amount: number
  total: number
  notes: string | null
  terms: string | null
  company: {
    name: string | null
    name_ar: string | null
    address: string | null
    vat_number: string | null
    commercial_registration: string | null
    logo_path: string | null
    bank_details: string | null
  }
  customer: { name: string; name_ar: string | null; vat_number: string | null; address: string | null }
  lines: Array<{
    description: string
    quantity: number
    unit_price: number
    discount: number
    vat_rate: number
    line_total: number
  }>
}

export type DocumentDetail = {
  document: Document
  customer: Customer
  lines: DocumentLine[]
  payments: Payment[]
}

export type InvoiceLineInput = {
  product_id: string
  description?: string
  quantity: number
  unit_price: number
  discount?: number
  vat_rate?: number
  vat_category?: 'standard' | 'zero_rated' | 'exempt'
  vat_reason?: string | null
}

export type InvoiceResult = { id: string; number: string }

export type DocumentMeta = {
  number?: string
  do_no?: string
  lpo_no?: string
  remarks?: string
  salesman_id?: string
  zatca_qr?: boolean
  show_photos?: boolean
  bank_box?: boolean
  receiver_signature?: boolean
  zatca_invoice_type?: 'standard' | 'simplified'
  vat_category?: 'standard' | 'zero_rated' | 'exempt'
  vat_reason?: string | null
  payment_terms?: string
  delivery_terms?: string
  follow_up_at?: string
}

export type NewProductInput = {
  brand: string
  name: string
  sku?: string | undefined
  unit?: string | undefined
  name_ar?: string | undefined
  category?: string | undefined
  unit_price?: number | undefined
  cost_price?: number | undefined
  reorder_level?: number | undefined
  pieces_per_carton?: number | undefined
  wattage?: string | undefined
  colour_temperature?: string | undefined
  supplier?: string | undefined
  notes?: string | undefined
  quantity?: number | undefined
  custom_fields?: Record<string, string> | undefined
}

export type AnalyticsMover = {
  id: string
  name: string
  brand: string
  units: number
  revenue: number
}

export type AnalyticsResponse = {
  filters: {
    from: string
    to: string
    brand: string | null
    category: string | null
    period: 'day' | 'month'
    deadDays: number
  }
  piecesByBrand: Array<{ brand: string; pieces: number; value: number }>
  valueByBrand: Array<{ brand: string; value: number }>
  topProducts: Array<{ id: string; name: string; brand: string; value: number; pieces: number }>
  stockHealth: { out: number; low: number; ok: number; noPrice: number }
  movementsPerPeriod: Array<{ period: string; incoming: number; outgoing: number; net: number }>
  salesPerMonth: Array<{ month: string; value: number }>
  invoicesPerMonth: Array<{ month: string; count: number }>
  topCustomers: Array<{ id: string; name: string; value: number }>
  fastSlowMovers: { fast: AnalyticsMover[]; slow: AnalyticsMover[] }
  deadStock: {
    count: number
    items: Array<{ id: string; name: string; brand: string; quantity: number; value: number }>
  }
  totals: { products: number; pieces: number; value: number }
}

export type ProductStatus = 'out' | 'low' | 'ok'

export type Product = {
  id: string
  sku: string | null
  brand: string
  name: string
  name_ar: string | null
  category: string | null
  unit_price: number | null
  cost_price: number | null
  reorder_level: number | null
  pieces_per_carton: number | null
  photo_path: string | null
  unit: string
  custom_fields: Record<string, string | null>
  notes: string | null
  wattage: string | null
  colour_temperature: string | null
  supplier: string | null
  quantity: number
  is_active: boolean
  archived_at: string | null
  created_at: string
  updated_at: string
}

export type ProductImage = {
  id: string
  product_id: string
  main_path: string
  thumb_path: string
  width: number | null
  height: number | null
  file_size: number | null
  is_primary: boolean
  sort_order: number
  uploaded_by: string | null
  uploaded_at: string
  created_at: string
  updated_at: string
}

export type StockMovement = {
  id: number
  product_id: string
  change: number
  type: 'opening' | 'purchase' | 'sale' | 'return' | 'adjustment' | 'damage' | 'sample'
  reference: string | null
  note: string | null
  document_id: string | null
  user_id: string | null
  created_at: string
}

export type Settings = {
  id: boolean
  company_name: string | null
  company_name_ar: string | null
  address: string | null
  address_ar: string | null
  vat_number: string | null
  commercial_registration: string | null
  logo_path: string | null
  bank_details: string | null
  vat_rate: number
  currency: string
  low_stock_threshold: number
  allow_negative_stock: boolean
  zatca_enabled: boolean
  quotation_validity_days: number
  product_columns: ProductColumn[]
  landline: string | null
  mobile: string | null
  email: string | null
  website: string | null
  bank_account_name: string | null
  bank_name: string | null
  iban: string | null
  swift: string | null
  watermark_enabled: boolean
  require_customer_vat_for_invoice: boolean
  brand_tagline: string | null
  watermark_text: string | null
  watermark_path: string | null
  whatsapp_payment_line: string | null
  whatsapp_delivery_line: string | null
  quantity_decimals: number
  page_border: boolean
  table_min_height: boolean
  arabic_header_digits: boolean
  receiver_signature: boolean
  qr_size_mm: number
  zatca_mode: 'off' | 'optional' | 'mandatory'
  zatca_invoice_type: 'standard' | 'simplified'
  seller_building_number: string | null
  seller_street: string | null
  seller_district: string | null
  seller_city: string | null
  seller_postal_code: string | null
  country: string | null
  tagline_ar: string | null
  signatory_name: string | null
  signatory_title: string | null
  stamp_path: string | null
  profile_version: number
  share_link_minutes: number
  allow_overpayment: boolean
  credit_note_limit: number | null
  document_number_formats: Record<string, string>
  terms: string | null
  updated_at: string
}

export type MovementView = {
  id: number
  change: number
  type: StockMovement['type']
  reference: string | null
  note: string | null
  created_at: string
  actor: string
}

export type MovementHistory = { count: number; items: MovementView[] }

export type PriceChange = {
  id: number
  created_at: string
  actor: string
  old_price: number | null
  new_price: number | null
  old_cost: number | null
  new_cost: number | null
}

export type DashboardResponse = {
  threshold: number
  items: Array<Product & { has_photos: boolean }>
  totals: {
    products: number
    pieces: number
    value: number
    out: number
    low: number
    noPrice: number
    noPhoto: number
  }
  filtered: { count: number; pieces: number; value: number }
}

export type ImportError = {
  row: number
  name: string
  kind: 'duplicate' | 'error'
  message: string
}

export type ImportResult = {
  inserted: number
  updated: number
  skipped: number
  errors: ImportError[]
}

export type AuditEntry = {
  id: number
  table_name: string
  record_id: string
  action: 'INSERT' | 'UPDATE' | 'DELETE'
  old_values: Record<string, unknown> | null
  new_values: Record<string, unknown> | null
  user_id: string | null
  created_at: string
}

/** Mirrors supabase/migrations/0001_auth_foundation.sql exactly. */
export interface Database {
  __InternalSupabase: { PostgrestVersion: '12.0.1' }
  public: {
    Tables: {
      profiles: {
        Row: Profile
        Insert: {
          id: string
          email: string
          full_name?: string | null
          role?: UserRole
          is_active?: boolean
          disabled_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          email?: string
          full_name?: string | null
          role?: UserRole
          is_active?: boolean
          disabled_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      products: {
        Row: Product
        Insert: {
          id?: string
          sku?: string | null
          brand: string
          name: string
          name_ar?: string | null
          category?: string | null
          unit_price?: number | null
          cost_price?: number | null
          reorder_level?: number | null
          pieces_per_carton?: number | null
          photo_path?: string | null
          custom_fields?: Record<string, string | null>
          notes?: string | null
          wattage?: string | null
          colour_temperature?: string | null
          supplier?: string | null
          quantity?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: Partial<Product>
        Relationships: []
      }
      product_images: {
        Row: ProductImage
        Insert: {
          id?: string
          product_id: string
          main_path: string
          thumb_path: string
          width?: number | null
          height?: number | null
          file_size?: number | null
          is_primary?: boolean
          sort_order?: number
          uploaded_by?: string | null
          uploaded_at?: string
          created_at?: string
          updated_at?: string
        }
        Update: Partial<ProductImage>
        Relationships: []
      }
      stock_movements: {
        Row: StockMovement
        Insert: {
          product_id: string
          change: number
          type: StockMovement['type']
          reference?: string | null
          note?: string | null
          document_id?: string | null
          user_id?: string | null
          created_at?: string
        }
        Update: never
        Relationships: []
      }
      settings: {
        Row: Settings
        Insert: Partial<Settings> & { id: boolean }
        Update: Partial<Settings>
        Relationships: []
      }
      salesmen: {
        Row: Salesman
        Insert: { id?: string; name: string; phone?: string | null; active?: boolean; created_at?: string }
        Update: Partial<Salesman>
        Relationships: []
      }
      customers: {
        Row: Customer
        Insert: {
          id?: string
          name: string
          name_ar?: string | null
          vat_number?: string | null
          address?: string | null
          phone?: string | null
          email?: string | null
          notes?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: Partial<Customer>
        Relationships: []
      }
      documents: {
        Row: Document
        Insert: Partial<Document> & { type: DocumentType; number: string; customer_id: string }
        Update: Partial<Document>
        Relationships: []
      }
      document_lines: {
        Row: DocumentLine
        Insert: {
          id?: string
          document_id: string
          product_id: string
          description: string
          quantity: number
          unit_price: number
          discount?: number
          vat_rate?: number
          line_total: number
        }
        Update: never
        Relationships: []
      }
      payments: {
        Row: Payment
        Insert: {
          id?: string
          document_id: string
          amount: number
          method: PaymentMethod
          paid_at?: string
          reference?: string | null
          created_by?: string | null
          created_at?: string
        }
        Update: never
        Relationships: []
      }
      jobs: {
        Row: Job
        Insert: Partial<Job> & { job_type: Job['job_type'] }
        Update: Partial<Job>
        Relationships: []
      }
      document_files: {
        Row: DocumentFile
        Insert: {
          id?: string
          document_id: string
          path: string
          kind: DocumentFile['kind']
          sha256: string
          size_bytes: number
          created_by?: string | null
          created_at?: string
        }
        Update: never
        Relationships: []
      }
      credit_note_links: {
        Row: CreditNoteLink
        Insert: {
          id?: string
          credit_note_id: string
          invoice_line_id: string
          quantity: number
          return_to_stock?: boolean
          created_at?: string
        }
        Update: never
        Relationships: []
      }
      document_snapshots: {
        Row: { id: string; document_id: string; data: QuotationSnapshot; created_at: string; created_by: string | null }
        Insert: { id?: string; document_id: string; data: QuotationSnapshot; created_at?: string; created_by?: string | null }
        Update: never
        Relationships: []
      }
      number_sequences: {
        Row: { doc_type: DocumentType; next_number: number }
        Insert: { doc_type: DocumentType; next_number?: number }
        Update: never
        Relationships: []
      }
      audit_log: {
        Row: AuditEntry
        Insert: {
          id?: number
          table_name: string
          record_id: string
          action: 'INSERT' | 'UPDATE' | 'DELETE'
          old_values?: Record<string, unknown> | null
          new_values?: Record<string, unknown> | null
          user_id?: string | null
          created_at?: string
        }
        Update: never
        Relationships: []
      }
    }
    Views: Record<string, never>
    Functions: {
      admin_update_profile: {
        Args: {
          p_user_id: string
          p_role?: UserRole
          p_is_active?: boolean
          p_full_name?: string
          p_disabled?: boolean
        }
        Returns: Profile
      }
      update_my_profile: {
        Args: { p_full_name: string }
        Returns: Profile
      }
      has_role: { Args: { p_role: UserRole }; Returns: boolean }
      is_active_user: { Args: Record<string, never>; Returns: boolean }
      company_profile_missing: { Args: Record<string, never>; Returns: string[] }
      assert_company_profile_complete: { Args: Record<string, never>; Returns: null }
      current_role: { Args: Record<string, never>; Returns: UserRole | null }
      get_inventory_brands: { Args: Record<string, never>; Returns: string[] }
      get_inventory_dashboard: {
        Args: {
          p_search?: string
          p_brand?: string | null
          p_status?: string | null
          p_sort?: string
          p_dir?: string
          p_limit?: number
          p_offset?: number
          p_no_photo?: boolean
        }
        Returns: DashboardResponse
      }
      admin_update_company_arabic: {
        Args: { p_address_ar?: string | undefined }
        Returns: Settings
      }
      admin_update_settings: {
        Args: {
          p_low_stock_threshold?: number | undefined
          p_vat_rate?: number | undefined
          p_currency?: string | undefined
          p_company_name?: string | undefined
          p_company_name_ar?: string | undefined
          p_address?: string | undefined
          p_vat_number?: string | undefined
          p_commercial_registration?: string | undefined
          p_quotation_validity_days?: number | undefined
          p_terms?: string | undefined
          p_allow_negative_stock?: boolean | undefined
          p_zatca_enabled?: boolean | undefined
          p_logo_path?: string | undefined
          p_bank_details?: string | undefined
          p_landline?: string | undefined
          p_mobile?: string | undefined
          p_email?: string | undefined
          p_website?: string | undefined
          p_bank_account_name?: string | undefined
          p_bank_name?: string | undefined
          p_iban?: string | undefined
          p_swift?: string | undefined
          p_watermark_enabled?: boolean | undefined
          p_require_customer_vat_for_invoice?: boolean | undefined
          p_brand_tagline?: string | undefined
          p_watermark_text?: string | undefined
          p_watermark_path?: string | undefined
          p_whatsapp_payment_line?: string | undefined
          p_whatsapp_delivery_line?: string | undefined
          p_quantity_decimals?: number | undefined
          p_page_border?: boolean | undefined
          p_table_min_height?: boolean | undefined
          p_arabic_header_digits?: boolean | undefined
          p_receiver_signature?: boolean | undefined
          p_qr_size_mm?: number | undefined
          p_zatca_mode?: 'off' | 'optional' | 'mandatory' | undefined
          p_zatca_invoice_type?: 'standard' | 'simplified' | undefined
          p_seller_building_number?: string | undefined
          p_seller_street?: string | undefined
          p_seller_district?: string | undefined
          p_seller_city?: string | undefined
          p_seller_postal_code?: string | undefined
          p_country?: string | undefined
          p_tagline_ar?: string | undefined
          p_signatory_name?: string | undefined
          p_signatory_title?: string | undefined
          p_stamp_path?: string | undefined
        }
        Returns: Settings
      }
      create_customer: {
        Args: {
          p_name: string
          p_name_ar?: string | undefined
          p_vat_number?: string | undefined
          p_address?: string | undefined
          p_phone?: string | undefined
          p_email?: string | undefined
          p_notes?: string | undefined
        }
        Returns: Customer
      }
      update_customer: {
        Args: {
          p_id: string
          p_name?: string | undefined
          p_name_ar?: string | undefined
          p_vat_number?: string | undefined
          p_address?: string | undefined
          p_phone?: string | undefined
          p_email?: string | undefined
          p_notes?: string | undefined
        }
        Returns: Customer
      }
      create_invoice: {
        Args: {
          p_customer_id: string
          p_lines: InvoiceLineInput[]
          p_discount?: number
          p_notes?: string | undefined
          p_terms?: string | undefined
          p_issue?: boolean
          p_due_date?: string | undefined
          p_number?: string | undefined
        }
        Returns: InvoiceResult
      }
      create_invoice_with_details: {
        Args: {
          p_customer_id: string
          p_lines: InvoiceLineInput[]
          p_discount?: number
          p_notes?: string | undefined
          p_terms?: string | undefined
          p_issue?: boolean
          p_due_date?: string | undefined
          p_meta?: DocumentMeta
        }
        Returns: InvoiceResult
      }
      admin_upsert_salesman: {
        Args: {
          p_id?: string | undefined
          p_name?: string | undefined
          p_phone?: string | undefined
          p_active?: boolean | undefined
        }
        Returns: Salesman
      }
      issue_invoice: { Args: { p_id: string }; Returns: Document }
      void_invoice: { Args: { p_id: string; p_reason: string }; Returns: Document }
      create_credit_note: {
        Args: {
          p_invoice_id: string
          p_lines: Array<{ line_id: string; quantity: number; return_to_stock?: boolean }>
          p_reason: string
          p_number: string
        }
        Returns: InvoiceResult
      }
      reverse_payment: {
        Args: { p_payment_id: string; p_reason: string }
        Returns: Payment
      }
      claim_jobs: {
        Args: { p_worker: string; p_limit?: number }
        Returns: {
          id: string
          job_type: Job['job_type']
          document_id: string | null
          payload: Record<string, unknown>
          attempts: number
        } | null
      }
      complete_job: { Args: { p_id: string }; Returns: null }
      fail_job: { Args: { p_id: string; p_error: string }; Returns: null }
      requeue_stuck_jobs: { Args: { p_minutes?: number }; Returns: number }
      retry_job: { Args: { p_id: string }; Returns: null }
      record_payment: {
        Args: {
          p_document_id: string
          p_amount: number
          p_method: PaymentMethod
          p_reference?: string | undefined
        }
        Returns: Document
      }
      record_refund: {
        Args: {
          p_invoice_id: string
          p_amount: number
          p_method: PaymentMethod
          p_reference?: string | undefined
        }
        Returns: Payment
      }
      update_delivery: {
        Args: {
          p_document_id: string
          p_status: DeliveryStatus
          p_delivered_at?: string | undefined
          p_remarks?: string | undefined
        }
        Returns: Document
      }
      get_documents: {
        Args: {
          p_type?: DocumentType | null
          p_status?: DocumentStatus | null
          p_customer_id?: string | null
          p_search?: string
          p_from?: string | null
          p_to?: string | null
          p_min_amount?: number | null
          p_max_amount?: number | null
          p_limit?: number
          p_offset?: number
          p_payment_status?: string | null
          p_delivery_status?: DeliveryStatus | null
          p_salesman_id?: string | null
          p_is_current?: boolean | null
        }
        Returns: { count: number; items: DocumentSummary[]; totals: { amount: number } }
      }
      get_document: { Args: { p_id: string }; Returns: DocumentDetail | null }
      create_quotation: {
        Args: {
          p_customer_id: string
          p_lines: InvoiceLineInput[]
          p_discount?: number
          p_notes?: string | undefined
          p_terms?: string | undefined
          p_valid_until?: string | undefined
          p_parent_id?: string | undefined
          p_version?: number
          p_number?: string | undefined
        }
        Returns: InvoiceResult
      }
      create_quotation_with_details: {
        Args: {
          p_customer_id: string
          p_lines: InvoiceLineInput[]
          p_discount?: number
          p_notes?: string | undefined
          p_terms?: string | undefined
          p_valid_until?: string | undefined
          p_parent_id?: string | undefined
          p_version?: number
          p_meta?: DocumentMeta
        }
        Returns: InvoiceResult
      }
      duplicate_quotation: { Args: { p_id: string }; Returns: InvoiceResult }
      revise_quotation: {
        Args: {
          p_id: string
          p_lines: InvoiceLineInput[]
          p_discount?: number
          p_notes?: string | undefined
          p_terms?: string | undefined
          p_valid_until?: string | undefined
          p_meta?: DocumentMeta
        }
        Returns: InvoiceResult
      }
      set_quotation_status: {
        Args: {
          p_id: string
          p_status: DocumentStatus
          p_note?: string | undefined
          p_via?: string | undefined
        }
        Returns: Document
      }
      convert_quotation_to_invoice: {
        Args: {
          p_id: string
          p_number?: string | undefined
          p_lpo_no?: string | undefined
          p_refresh_prices?: boolean
          p_request_id?: string | undefined
        }
        Returns: InvoiceResult
      }
      expire_overdue_quotations: { Args: Record<string, never>; Returns: number }
      extend_quotation_validity: {
        Args: { p_id: string; p_valid_until: string }
        Returns: Document
      }
      delete_quotation_draft: { Args: { p_id: string }; Returns: null }
      save_document_snapshot: {
        Args: { p_document_id: string; p_data: QuotationSnapshot }
        Returns: string
      }
      get_document_snapshot: { Args: { p_document_id: string }; Returns: QuotationSnapshot | null }
      get_customers: { Args: { p_search?: string }; Returns: CustomerOption[] }
      get_document_pdf_file: {
        Args: { p_id: string; p_language: string }
        Returns: { path: string; hash: string; generatedAt: string } | null
      }
      get_document_pdf_payload: {
        Args: { p_id: string; p_language: string }
        Returns: Record<string, unknown>
      }
      get_document_pdf_payload_v2: {
        Args: { p_id: string; p_language: string }
        Returns: Record<string, unknown>
      }
      document_number_exists: {
        Args: { p_type: DocumentType; p_number: string; p_exclude_id?: string | undefined }
        Returns: boolean
      }
      admin_set_primary_photo: { Args: { p_id: string }; Returns: null }
      admin_reorder_photos: {
        Args: { p_product_id: string; p_order: string[] }
        Returns: null
      }
      admin_delete_photo: {
        Args: { p_id: string }
        Returns: { main: string; thumb: string }
      }
      set_document_photos: {
        Args: { p_id: string; p_show: boolean }
        Returns: null
      }
      set_document_print_copy: {
        Args: { p_id: string; p_value: boolean }
        Returns: null
      }
      mark_document_pdf: {
        Args: { p_id: string; p_language: string; p_path: string; p_hash: string }
        Returns: Record<string, unknown>
      }
      update_product: {
        Args: {
          p_id: string
          p_sku?: string | undefined
          p_brand?: string | undefined
          p_name?: string | undefined
          p_name_ar?: string | undefined
          p_category?: string | undefined
          p_unit_price?: number | undefined
          p_cost_price?: number | undefined
          p_reorder_level?: number | undefined
          p_pieces_per_carton?: number | undefined
          p_wattage?: string | undefined
          p_colour_temperature?: string | undefined
          p_supplier?: string | undefined
          p_notes?: string | undefined
          p_photo_path?: string | undefined
        }
        Returns: Product
      }
      record_stock_movement: {
        Args: {
          p_product_id: string
          p_change: number
          p_type: StockMovement['type']
          p_reference?: string | undefined
          p_note?: string | undefined
          p_allow_negative?: boolean | undefined
        }
        Returns: Product
      }
      stocktake_product: {
        Args: { p_product_id: string; p_counted: number; p_note?: string | undefined }
        Returns: Product
      }
      archive_product: { Args: { p_id: string }; Returns: Product }
      restore_product: { Args: { p_id: string }; Returns: Product }
      get_product_movements: {
        Args: {
          p_product_id: string
          p_type?: string | null
          p_from?: string | null
          p_to?: string | null
          p_limit?: number
          p_offset?: number
        }
        Returns: MovementHistory
      }
      get_product_price_history: {
        Args: { p_product_id: string }
        Returns: PriceChange[]
      }
      get_archived_products: { Args: Record<string, never>; Returns: Product[] }
      get_analytics_categories: { Args: Record<string, never>; Returns: string[] }
      admin_add_product_column: {
        Args: { p_key: string; p_label: string; p_type?: string }
        Returns: ProductColumn[]
      }
      admin_rename_product_column: {
        Args: { p_key: string; p_label: string }
        Returns: ProductColumn[]
      }
      admin_delete_product_column: {
        Args: { p_key: string }
        Returns: ProductColumn[]
      }
      admin_merge_product_columns: {
        Args: {
          p_keys: string[]
          p_target: string
          p_label: string
          p_separator?: string
          p_delete_sources?: boolean
        }
        Returns: { columns: ProductColumn[]; productsUpdated: number }
      }
      admin_create_product: {
        Args: {
          p_brand: string
          p_name: string
          p_sku?: string | undefined
          p_name_ar?: string | undefined
          p_category?: string | undefined
          p_unit_price?: number | undefined
          p_cost_price?: number | undefined
          p_reorder_level?: number | undefined
          p_pieces_per_carton?: number | undefined
          p_wattage?: string | undefined
          p_colour_temperature?: string | undefined
          p_supplier?: string | undefined
          p_notes?: string | undefined
          p_opening_quantity?: number
          p_custom_fields?: Record<string, string>
        }
        Returns: Product
      }
      admin_batch_create_products: {
        Args: { p_items: NewProductInput[] }
        Returns: { inserted: number; errors: Array<{ row: number; message: string }> }
      }
      admin_update_custom_field: {
        Args: { p_product_id: string; p_key: string; p_value: string }
        Returns: Product
      }
      admin_archive_products: {
        Args: { p_ids: string[] }
        Returns: number
      }
      admin_create_product_with_codes: {
        Args: {
          p_brand: string
          p_name: string
          p_sku?: string | undefined
          p_unit?: string
          p_unit_price?: number | undefined
          p_opening_quantity?: number
        }
        Returns: Product
      }
      admin_update_product_codes: {
        Args: { p_id: string; p_barcode: string; p_unit: string }
        Returns: Product
      }
      get_analytics: {
        Args: {
          p_from?: string | null
          p_to?: string | null
          p_brand?: string | null
          p_category?: string | null
          p_period?: string
          p_dead_days?: number
        }
        Returns: AnalyticsResponse
      }
      import_products: {
        Args: { p_items: Array<Record<string, string>>; p_update_existing?: boolean }
        Returns: ImportResult
      }
    }
    Enums: { user_role: UserRole }
    CompositeTypes: Record<string, never>
  }
}

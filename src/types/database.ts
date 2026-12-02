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
export type DeliveryStatus = 'not_delivered' | 'delivered'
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
}

export type DocumentSummary = {
  id: string
  type: DocumentType
  number: string
  status: DocumentStatus
  issue_date: string
  total: number
  delivery_status: DeliveryStatus
  version: number
  valid_until: string | null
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
}

export type InvoiceResult = { id: string; number: string }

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
  items: Product[]
  totals: {
    products: number
    pieces: number
    value: number
    out: number
    low: number
    noPrice: number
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
        }
        Returns: DashboardResponse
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
        }
        Returns: InvoiceResult
      }
      issue_invoice: { Args: { p_id: string }; Returns: Document }
      void_invoice: { Args: { p_id: string; p_reason: string }; Returns: Document }
      create_credit_note: {
        Args: { p_invoice_id: string; p_lines: Array<{ line_id: string; quantity: number }>; p_reason: string }
        Returns: InvoiceResult
      }
      record_payment: {
        Args: {
          p_document_id: string
          p_amount: number
          p_method: PaymentMethod
          p_reference?: string | undefined
        }
        Returns: Document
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
        }
        Returns: InvoiceResult
      }
      set_quotation_status: {
        Args: { p_id: string; p_status: DocumentStatus }
        Returns: Document
      }
      convert_quotation_to_invoice: { Args: { p_id: string }; Returns: InvoiceResult }
      save_document_snapshot: {
        Args: { p_document_id: string; p_data: QuotationSnapshot }
        Returns: string
      }
      get_document_snapshot: { Args: { p_document_id: string }; Returns: QuotationSnapshot | null }
      get_customers: { Args: { p_search?: string }; Returns: CustomerOption[] }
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

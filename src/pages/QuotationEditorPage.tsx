import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { buildQuotationWhatsAppText } from '../lib/quotations'
import { CustomerPicker } from '../components/invoicing/CustomerPicker'
import { DownloadPdfButton } from '../components/invoicing/DownloadPdfButton'
import { ProductPickerModal } from '../components/invoicing/ProductPickerModal'
import { ProductSelect } from '../components/invoicing/ProductSelect'
import { useAuth } from '../hooks/useAuth'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { computeInvoiceTotals } from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import type { CustomerOption, DocumentDetail, InvoiceLineInput, Product, Settings } from '../types/database'

type VatCategory = 'standard' | 'zero_rated' | 'exempt'

type DraftLine = {
  key: string
  product: Product | null
  description: string
  quantity: string
  price: string
  discount: string
  vatRate: string
  vatCategory: VatCategory
  vatReason: string
}

type LineErrors = {
  product?: string | undefined
  quantity?: string | undefined
  price?: string | undefined
  vatReason?: string | undefined
}

type FieldErrors = {
  number?: string | undefined
  customer?: string | undefined
  date?: string | undefined
  lines: Record<string, LineErrors>
}

function emptyErrors(): FieldErrors {
  return { lines: {} }
}

function today(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function newLine(): DraftLine {
  return {
    key: crypto.randomUUID(),
    product: null,
    description: '',
    quantity: '1',
    price: '',
    discount: '0',
    vatRate: '',
    vatCategory: 'standard',
    vatReason: '',
  }
}

export function QuotationEditorPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const revising = Boolean(id)
  const { t, language } = useI18n()
  const { profile } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const [customerId, setCustomerId] = useState('')
  const [newCustomer, setNewCustomer] = useState({ name: '', name_ar: '', vat_number: '', email: '', phone: '' })
  const [newCustomerNameError, setNewCustomerNameError] = useState<string | null>(null)
  const [showNewCustomer, setShowNewCustomer] = useState(false)
  const [lines, setLines] = useState<DraftLine[]>([newLine()])
  const [discount, setDiscount] = useState('0')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState('')
  const [validUntil, setValidUntil] = useState('')
  const [pickerTarget, setPickerTarget] = useState<{ index: number; key: string } | null>(null)
  const [summaryError, setSummaryError] = useState<string | null>(null)
  const [errors, setErrors] = useState<FieldErrors>(emptyErrors)
  const [numberTaken, setNumberTaken] = useState(false)
  const [showLastNumbers, setShowLastNumbers] = useState(false)
  const [documentNumber, setDocumentNumber] = useState('')
  const [doNo, setDoNo] = useState('')
  const [lpoNo, setLpoNo] = useState('')
  const [issueDate, setIssueDate] = useState(today)
  const [salesmanId, setSalesmanId] = useState('')
  const [remarks, setRemarks] = useState('')
  const [zatcaQr, setZatcaQr] = useState(false)
  const [showPhotos, setShowPhotos] = useState(false)
  const [bankBox, setBankBox] = useState(false)
  const [receiverSignature, setReceiverSignature] = useState(false)
  const [savedDocument, setSavedDocument] = useState<{ id: string; number: string } | null>(null)
  const [mode, setMode] = useState<'quick' | 'full'>('full')
  const [paymentTerms, setPaymentTerms] = useState('')
  const [deliveryTerms, setDeliveryTerms] = useState('')
  const [followUpAt, setFollowUpAt] = useState('')

  const debouncedNumber = useDebouncedValue(documentNumber.trim(), 300)

  const customers = useQuery({
    queryKey: ['customers'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_customers', { p_search: '' })
      if (error) throw error
      return data
    },
  })

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  const source = useQuery({
    queryKey: ['document', id],
    enabled: revising,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document', { p_id: id ?? '' })
      if (error) throw error
      return data
    },
  })

  const catalogue = useQuery({
    queryKey: ['quotation-catalogue'],
    enabled: revising,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', { p_limit: 100000 })
      if (error) throw error
      return data.items
    },
  })

  const salesmen = useQuery({
    queryKey: ['salesmen'],
    queryFn: async () => {
      const { data, error } = await supabase.from('salesmen').select('*').order('name')
      if (error) throw error
      return data
    },
  })

  const lastNumbers = useQuery({
    queryKey: ['last-numbers', 'quotation'],
    enabled: showLastNumbers,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_documents', {
        p_type: 'quotation',
        p_limit: 8,
        p_offset: 0,
      })
      if (error) throw error
      return data.items.map((item) => item.number)
    },
  })

  useEffect(() => {
    const detail = source.data
    if (!detail || !catalogue.data) return
    const doc = detail.document
    setCustomerId(doc.customer_id)
    setNotes(doc.notes ?? '')
    setTerms(doc.terms ?? '')
    setDiscount(String(doc.discount - detail.lines.reduce((sum, line) => sum + line.discount, 0)))
    setValidUntil(doc.valid_until ?? '')
    setIssueDate(doc.issue_date)
    setDocumentNumber(doc.number)
    setDoNo(doc.do_no ?? '')
    setLpoNo(doc.lpo_no ?? '')
    setRemarks(doc.remarks ?? '')
    setSalesmanId(doc.salesman_id ?? '')
    setZatcaQr(Boolean(doc.zatca_qr))
    setShowPhotos(Boolean(doc.show_photos))
    setBankBox(Boolean(doc.bank_box))
    setReceiverSignature(Boolean(doc.receiver_signature))
    setSavedDocument({ id: doc.id, number: doc.number })
    setLines(
      detail.lines.map((line) => ({
        key: crypto.randomUUID(),
        product: catalogue.data.find((product) => product.id === line.product_id) ?? null,
        description: line.description,
        quantity: String(line.quantity),
        price: String(line.unit_price),
        discount: String(line.discount),
        vatRate: String(line.vat_rate),
        vatCategory: line.vat_category ?? 'standard',
        vatReason: line.vat_reason ?? '',
      })),
    )
  }, [source.data, catalogue.data])

  useEffect(() => {
    let cancelled = false
    if (!debouncedNumber) {
      setNumberTaken(false)
      return
    }
    void supabase
      .rpc('document_number_exists', {
        p_type: 'quotation',
        p_number: debouncedNumber,
        ...(revising && id ? { p_exclude_id: id } : {}),
      })
      .then(({ data, error }) => {
        if (cancelled || error) return
        setNumberTaken(Boolean(data))
      })
    return () => {
      cancelled = true
    }
  }, [debouncedNumber, revising, id])

  useEffect(() => {
    if (salesmanId || !salesmen.data || !profile?.full_name) return
    const name = profile.full_name.trim().toLowerCase()
    const match = salesmen.data.find(
      (person) => person.active && person.name.trim().toLowerCase() === name,
    )
    if (match) setSalesmanId(match.id)
  }, [salesmen.data, profile?.full_name, salesmanId])

  const createCustomer = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('create_customer', {
        p_name: newCustomer.name,
        p_name_ar: newCustomer.name_ar || undefined,
        p_vat_number: newCustomer.vat_number || undefined,
        p_email: newCustomer.email || undefined,
        p_phone: newCustomer.phone || undefined,
      })
      if (error) throw error
      return data
    },
    onSuccess: (customer) => {
      void queryClient.invalidateQueries({ queryKey: ['customers'] })
      void queryClient.invalidateQueries({ queryKey: ['customer-picker'] })
      setCustomerId(customer.id)
      setShowNewCustomer(false)
      setNewCustomerNameError(null)
      setNewCustomer({ name: '', name_ar: '', vat_number: '', email: '', phone: '' })
      showToast(t('invoice.customer.created'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const save = useMutation({
    mutationFn: async (number: string): Promise<{ id: string; number: string }> => {
      const payload: InvoiceLineInput[] = lines.map((line) => ({
        product_id: line.product!.id,
        description: line.description || line.product!.name,
        quantity: Number(line.quantity),
        unit_price: Number(line.price),
        discount: Number(line.discount || 0),
        vat_rate: Number(line.vatRate || settings.data?.vat_rate || 15),
        vat_category: line.vatCategory,
        vat_reason: line.vatCategory === 'standard' ? null : line.vatReason.trim(),
      }))
      const response = revising
        ? await supabase.rpc('revise_quotation', {
            p_id: id ?? '',
            p_lines: payload,
            p_discount: Number(discount || 0),
            p_notes: notes || undefined,
            p_terms: terms || undefined,
            p_valid_until: validUntil || undefined,
            p_meta: {
              ...(salesmanId ? { salesman_id: salesmanId } : {}),
              ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
              show_photos: showPhotos,
              bank_box: bankBox,
              receiver_signature: receiverSignature,
              ...(paymentTerms.trim() ? { payment_terms: paymentTerms.trim() } : {}),
              ...(deliveryTerms.trim() ? { delivery_terms: deliveryTerms.trim() } : {}),
              ...(followUpAt ? { follow_up_at: new Date(followUpAt).toISOString() } : {}),
            },
          })
        : await supabase.rpc('create_quotation_with_details', {
            p_customer_id: customerId,
            p_lines: payload,
            p_discount: Number(discount || 0),
            p_notes: notes || undefined,
            p_terms: terms || undefined,
            p_valid_until: validUntil || undefined,
            p_meta: {
              number,
              ...(doNo.trim() ? { do_no: doNo.trim() } : {}),
              ...(lpoNo.trim() ? { lpo_no: lpoNo.trim() } : {}),
              ...(salesmanId ? { salesman_id: salesmanId } : {}),
              ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
              zatca_qr: zatcaQr,
              show_photos: showPhotos,
              bank_box: bankBox,
              receiver_signature: receiverSignature,
              ...(paymentTerms.trim() ? { payment_terms: paymentTerms.trim() } : {}),
              ...(deliveryTerms.trim() ? { delivery_terms: deliveryTerms.trim() } : {}),
              ...(followUpAt ? { follow_up_at: new Date(followUpAt).toISOString() } : {}),
            },
          })
      if (response.error) throw response.error
      return response.data
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['quotations'] })
      void queryClient.invalidateQueries({ queryKey: ['document', id] })
      void queryClient.invalidateQueries({ queryKey: ['last-numbers', 'quotation'] })
      setSavedDocument(result)
      showToast(
        t(revising ? 'quotation.action.revised' : 'quotation.editor.created', {
          number: result.number,
        }),
        'success',
      )
    },
    onError: () => setSummaryError(t('invoice.editor.validation')),
  })

  const send = useMutation({
    mutationFn: async (documentId: string) => {
      const { error } = await supabase.rpc('set_quotation_status', {
        p_id: documentId,
        p_status: 'sent',
        p_via: 'app',
      })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['quotations'] })
      void queryClient.invalidateQueries({ queryKey: ['document', savedDocument?.id] })
      showToast(t('quotation.action.statusUpdated'), 'success')
      navigate(`/quotations/${savedDocument?.id}`)
    },
    onError: (error) => {
      setSummaryError(error.message)
      showToast(error.message, 'error')
    },
  })

  const currency = settings.data?.currency ?? 'SAR'
  const defaultVat = settings.data?.vat_rate ?? 15
  const selectedCustomer = customers.data?.find((customer) => customer.id === customerId)

  const computedLines: InvoiceLineInput[] = lines.map((line) => ({
    product_id: line.product?.id ?? '',
    quantity: Number(line.quantity || 0),
    unit_price: Number(line.price || 0),
    discount: Number(line.discount || 0),
    vat_rate: Number(line.vatRate || defaultVat),
    vat_category: line.vatCategory,
    vat_reason: line.vatCategory === 'standard' ? null : line.vatReason.trim(),
  }))

  let totals: ReturnType<typeof computeInvoiceTotals> | null = null
  try {
    totals = computeInvoiceTotals(computedLines, Number(discount || 0), defaultVat)
  } catch {
    totals = null
  }

  function updateLine(index: number, patch: Partial<DraftLine>) {
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)))
  }

  function focusQty(key: string) {
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>(`[data-qty-key="${key}"]`)?.focus()
    })
  }

  function selectProduct(index: number, product: Product) {
    updateLine(index, {
      product,
      description: product.name,
      price: product.unit_price === null ? '' : String(product.unit_price),
      vatRate: '',
      vatCategory: 'standard',
      vatReason: '',
    })
    focusQty(lines[index]!.key)
  }

  function setVatCategory(index: number, category: VatCategory) {
    const line = lines[index]!
    updateLine(index, {
      vatCategory: category,
      vatRate: category === 'standard' ? '' : '0',
      vatReason: category === 'standard' ? '' : line.vatReason,
    })
  }

  function submitNewCustomer() {
    if (!newCustomer.name.trim()) {
      setNewCustomerNameError(t('doc.buyerName'))
      return
    }
    setNewCustomerNameError(null)
    createCustomer.mutate()
  }

  async function run(nextIntent: 'draft' | 'send') {
    const nextErrors = emptyErrors()
    const number = documentNumber.trim()

    if (nextIntent === 'send' && !number) {
      nextErrors.number = t('doc.numberRequired')
    } else if (number) {
      const { data, error } = await supabase.rpc('document_number_exists', {
        p_type: 'quotation',
        p_number: number,
        ...(revising && id ? { p_exclude_id: id } : {}),
      })
      if (!error && data) nextErrors.number = t('doc.numberUsed', { number })
    }
    if (!customerId) nextErrors.customer = t('invoice.customer.select')
    if (!issueDate) nextErrors.date = t('doc.date')

    lines.forEach((line) => {
      const lineError: LineErrors = {}
      if (!line.product) lineError.product = t('invoice.line.chooseProduct')
      const quantity = Number(line.quantity)
      if (!Number.isInteger(quantity) || quantity <= 0) lineError.quantity = t('invoice.line.quantity')
      const price = Number(line.price)
      if (line.price.trim() === '' || !Number.isFinite(price) || price < 0) {
        lineError.price = t('invoice.line.price')
      }
      if (line.vatCategory !== 'standard' && !line.vatReason.trim()) {
        lineError.vatReason = t('doc.vatReason')
      }
      if (Object.keys(lineError).length > 0) nextErrors.lines[line.key] = lineError
    })

    const hasErrors =
      Boolean(nextErrors.number || nextErrors.customer || nextErrors.date) ||
      Object.keys(nextErrors.lines).length > 0
    setErrors(nextErrors)
    setSummaryError(hasErrors || !totals ? t('invoice.editor.validation') : null)
    if (hasErrors || !totals) return

    try {
      const result = await save.mutateAsync(number)
      if (nextIntent === 'send') await send.mutateAsync(result.id)
    } catch {
      setSummaryError(t('invoice.editor.validation'))
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run('draft')
  }

  const numberError =
    errors.number ?? (numberTaken ? t('doc.numberUsed', { number: documentNumber.trim() }) : null)
  const previewDetail = {
    document: {
      number: documentNumber || 'DRAFT',
      total: totals?.total ?? 0,
      vat_amount: totals?.vatAmount ?? 0,
      currency,
    },
    customer: {
      name: selectedCustomer?.name || newCustomer.name || '-',
      phone: selectedCustomer?.phone || newCustomer.phone || null,
    },
    lines: lines.filter((line) => line.product).map((line) => ({
      description: line.description || line.product!.name,
      quantity: Number(line.quantity || 0),
      unit_price: Number(line.price || 0),
      discount: Number(line.discount || 0),
      vat_rate: Number(line.vatRate || defaultVat),
    })),
  } as unknown as DocumentDetail

  const whatsappPreview = buildQuotationWhatsAppText(
    previewDetail,
    (settings.data ?? { vat_rate: defaultVat, currency }) as Settings,
    salesmen.data?.find((person) => person.id === salesmanId) ?? null,
  )

  const previewTitle = savedDocument
    ? t('doc.previewPdf')
    : `${t('doc.previewPdf')}: ${t(revising ? 'quotation.action.revise' : 'quotation.new')}`

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to="/quotations" className="text-sm font-medium text-[var(--accent)] hover:underline">
          ← {t('quotation.back')}
        </Link>
        <h1 className="display mt-3 text-[var(--ink)]">
          {t(revising ? 'quotation.revise.title' : 'quotation.new')}
        </h1>
      </div>

      <div className="flex gap-2 border-b border-[var(--line)]">
        {(['quick', 'full'] as const).map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setMode(option)}
            className={[
              'min-h-11 border-b-2 px-3 text-[12px] transition-colors',
              mode === option
                ? 'border-[var(--ink)] font-medium text-[var(--ink)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]',
            ].join(' ')}
          >
            {t(`quotation.mode.${option}` as TranslationKey)}
          </button>
        ))}
      </div>

      {mode === 'quick' ? (
        <Card>
          <h2 className="section-title">{t('quotation.quick.whatsappPreview')}</h2>
          <pre className="mt-3 whitespace-pre-wrap rounded-sm bg-[var(--surface-2)] p-4 font-mono text-[12px]">{whatsappPreview}</pre>
        </Card>
      ) : null}

      <form onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-6">
          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.field.customer')}</h2>
            <div className="mt-4 flex flex-wrap items-start gap-3">
              <CustomerPicker
                value={customerId}
                selectedLabel={selectedCustomer?.name_ar || selectedCustomer?.name || ''}
                onSelect={(customer: CustomerOption) => {
                  setCustomerId(customer.id)
                  setErrors((current) => ({ ...current, customer: undefined }))
                }}
                onNew={() => setShowNewCustomer(true)}
                error={errors.customer ?? undefined}
              />
            </div>
            {showNewCustomer ? (
              <div className="mt-4 grid gap-3 rounded-lg border border-[var(--line)] p-4 sm:grid-cols-2">
                <TextField
                  label="invoice.customer.name"
                  labelText={t('doc.buyerName')}
                  value={newCustomer.name}
                  error={newCustomerNameError}
                  onChange={(event) => setNewCustomer((v) => ({ ...v, name: event.target.value }))}
                />
                <TextField label="invoice.customer.nameAr" value={newCustomer.name_ar} onChange={(event) => setNewCustomer((v) => ({ ...v, name_ar: event.target.value }))} />
                <TextField label="invoice.customer.vat" value={newCustomer.vat_number} onChange={(event) => setNewCustomer((v) => ({ ...v, vat_number: event.target.value }))} />
                <TextField label="invoice.customer.email" type="email" value={newCustomer.email} onChange={(event) => setNewCustomer((v) => ({ ...v, email: event.target.value }))} />
                <TextField label="invoice.customer.phone" value={newCustomer.phone} onChange={(event) => setNewCustomer((v) => ({ ...v, phone: event.target.value }))} />
                <div className="flex items-end">
                  <Button variant="secondary" loading={createCustomer.isPending} onClick={submitNewCustomer}>
                    {t('invoice.customer.create')}
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>

          <Card>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.detail.lines')}</h2>
              <Button variant="secondary" onClick={() => setLines((current) => [...current, newLine()])}>{t('invoice.line.add')}</Button>
            </div>
            <div className="mt-4 flex flex-col gap-4">
              {lines.map((line, index) => {
                const lineError = errors.lines[line.key] ?? {}
                return (
                  <div key={line.key} className="rounded-xl border border-[var(--line)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p dir="auto" className="font-medium text-[var(--ink)]">
                          {line.product ? `${line.product.brand}: ${line.product.name}` : t('invoice.line.product')}
                        </p>
                        {line.product ? (
                          <p className="text-xs text-[var(--faint)]">{t('quotation.availability', { count: line.product.quantity })}</p>
                        ) : null}
                      </div>
                      <div className="flex gap-2">
                        <Button variant="secondary" onClick={() => setPickerTarget({ index, key: line.key })}>{t('invoice.line.search')}</Button>
                        <Button variant="ghost" disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, i) => i !== index))}>
                          {t('invoice.line.remove')}
                        </Button>
                      </div>
                    </div>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <ProductSelect
                        value={line.product?.id ?? null}
                        error={lineError.product ?? null}
                        onSelect={(product) => selectProduct(index, product)}
                      />
                      <TextField label="invoice.line.description" value={line.description} onChange={(event) => updateLine(index, { description: event.target.value })} />
                      <TextField
                        label="invoice.line.quantity"
                        type="number"
                        data-qty-key={line.key}
                        value={line.quantity}
                        error={lineError.quantity ?? null}
                        onChange={(event) => updateLine(index, { quantity: event.target.value })}
                      />
                      <TextField
                        label="invoice.line.price"
                        type="number"
                        value={line.price}
                        error={lineError.price ?? null}
                        onChange={(event) => updateLine(index, { price: event.target.value })}
                      />
                      <TextField label="invoice.line.discount" type="number" value={line.discount} onChange={(event) => updateLine(index, { discount: event.target.value })} />
                      <TextField label="invoice.line.vat" type="number" value={line.vatRate || String(defaultVat)} onChange={(event) => updateLine(index, { vatRate: event.target.value })} />
                      <label className="flex flex-col gap-1.5">
                        <span className="eyebrow">{t('doc.vatCategory')}</span>
                        <select
                          value={line.vatCategory}
                          onChange={(event) => setVatCategory(index, event.target.value as VatCategory)}
                          className="min-h-11 w-full rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-[13px] text-[var(--ink)]"
                        >
                          <option value="standard">{t('doc.standardVat')}</option>
                          <option value="zero_rated">{t('doc.zeroRated')}</option>
                          <option value="exempt">{t('doc.exempt')}</option>
                        </select>
                      </label>
                      {line.vatCategory !== 'standard' ? (
                        <TextField
                          label="doc.vatReason"
                          value={line.vatReason}
                          error={lineError.vatReason ?? null}
                          onChange={(event) => updateLine(index, { vatReason: event.target.value })}
                        />
                      ) : null}
                    </div>
                    <p className="mt-3 text-end text-sm font-semibold tabular-nums">{formatMoney(totals?.lineTotals[index] ?? 0, language, currency)}</p>
                  </div>
                )
              })}
            </div>
          </Card>

          <Card>
            <h2 className="text-base font-semibold">{t('doc.number')}</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <TextField
                label="doc.number"
                value={documentNumber}
                error={numberError}
                onChange={(event) => {
                  setDocumentNumber(event.target.value)
                  setNumberTaken(false)
                  setErrors((current) => ({ ...current, number: undefined }))
                }}
              />
              <TextField label="doc.date" type="date" value={issueDate} error={errors.date ?? null} onChange={(event) => setIssueDate(event.target.value)} />
              <TextField label="doc.doNo" value={doNo} onChange={(event) => setDoNo(event.target.value)} />
              <TextField label="doc.lpoNo" value={lpoNo} onChange={(event) => setLpoNo(event.target.value)} />
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">{t('doc.salesman')}</span>
                <select
                  value={salesmanId}
                  onChange={(event) => setSalesmanId(event.target.value)}
                  className="min-h-11 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm"
                >
                  <option value="">-</option>
                  {salesmen.data?.map((person) => (
                    <option key={person.id} value={person.id}>{person.name}</option>
                  ))}
                </select>
              </label>
              <div className="sm:col-span-2"><TextField label="doc.remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} /></div>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={zatcaQr} onChange={(event) => setZatcaQr(event.target.checked)} />
                {t('doc.zatcaQr')}
              </label>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={bankBox} onChange={(event) => setBankBox(event.target.checked)} />
                {t('doc.bankBox')}
              </label>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={receiverSignature} onChange={(event) => setReceiverSignature(event.target.checked)} />
                {t('doc.receiverSignature')}
              </label>
              <label className="flex flex-col gap-1 text-sm sm:col-span-2">
                <span className="flex items-center gap-2">
                  <input type="checkbox" checked={showPhotos} onChange={(event) => setShowPhotos(event.target.checked)} />
                  {t('doc.showPhotos')}
                </span>
                <span className="text-[11px] text-[var(--faint)]">{t('doc.showPhotosHint')}</span>
              </label>
              <div className="sm:col-span-2">
                <button
                  type="button"
                  onClick={() => setShowLastNumbers((value) => !value)}
                  className="text-xs font-medium text-[var(--accent)] hover:underline"
                  aria-expanded={showLastNumbers}
                >
                  {t('doc.showLastNumbers')}
                </button>
                {showLastNumbers ? (
                  <div className="mt-2 rounded-lg border border-[var(--line)] p-3">
                    {lastNumbers.isLoading ? (
                      <p className="text-xs text-[var(--faint)]">{t('common.loading')}</p>
                    ) : (lastNumbers.data ?? []).length === 0 ? (
                      <p className="text-xs text-[var(--faint)]">{t('common.noResults')}</p>
                    ) : (
                      <ul className="flex flex-wrap gap-2">
                        {lastNumbers.data?.map((number) => (
                          <li key={number} dir="ltr" className="rounded-sm bg-[var(--surface-2)] px-2 py-1 text-xs tabular-nums">
                            {number}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>
              <div className="sm:col-span-2"><TextField label="invoice.field.notes" value={notes} onChange={(event) => setNotes(event.target.value)} /></div>
              <div className="sm:col-span-2"><TextField label="invoice.field.terms" value={terms} onChange={(event) => setTerms(event.target.value)} /></div>
              {mode === 'full' ? (
                <>
                  <div className="sm:col-span-2"><TextField label="quotation.paymentTerms" value={paymentTerms} onChange={(event) => setPaymentTerms(event.target.value)} /></div>
                  <div className="sm:col-span-2"><TextField label="quotation.deliveryTerms" value={deliveryTerms} onChange={(event) => setDeliveryTerms(event.target.value)} /></div>
                  <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
                    <span className="eyebrow">{t('quotation.followUp')}</span>
                    <input
                      type="datetime-local"
                      value={followUpAt}
                      onChange={(event) => setFollowUpAt(event.target.value)}
                      className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-[13px]"
                    />
                  </label>
                </>
              ) : null}
            </div>
          </Card>
        </div>

        <Card className="h-fit">
          <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.detail.totals')}</h2>
          <div className="mt-4 flex flex-col gap-3">
            <TextField label="invoice.field.discount" type="number" value={discount} onChange={(event) => setDiscount(event.target.value)} />
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium">{t('quotation.field.validUntil')}</span>
              <input
                type="date"
                value={validUntil}
                onChange={(event) => setValidUntil(event.target.value)}
                className="min-h-11 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm"
              />
              <span className="text-xs text-[var(--faint)]">{t('quotation.validity.help')}</span>
            </label>
          </div>
          <dl className="mt-5 space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.subtotal')}</dt><dd className="tabular-nums">{formatMoney(totals?.subtotal ?? 0, language, currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.discount')}</dt><dd className="tabular-nums">− {formatMoney(totals?.discount ?? 0, language, currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.vat')}</dt><dd className="tabular-nums">{formatMoney(totals?.vatAmount ?? 0, language, currency)}</dd></div>
            <div className="flex justify-between border-t border-[var(--line)] pt-2 text-base font-bold"><dt>{t('invoice.field.total')}</dt><dd className="tabular-nums">{formatMoney(totals?.total ?? 0, language, currency)}</dd></div>
          </dl>
          {summaryError ? <div className="mt-4"><Alert tone="error">{summaryError}</Alert></div> : null}
          {savedDocument ? (
            <p className="mt-3 text-xs">
              <Link
                to={`/quotations/${savedDocument.id}`}
                className="text-[var(--accent)] hover:underline"
              >
                {t('quotation.editor.created', { number: savedDocument.number })}
              </Link>
            </p>
          ) : null}
          <div className="mt-5 flex flex-col gap-2">
            <Button type="button" variant="secondary" className="w-full" loading={save.isPending} onClick={() => void run('draft')}>
              {t('quotation.editor.save')}
            </Button>
            <Button type="button" className="w-full" loading={send.isPending || save.isPending} onClick={() => void run('send')}>
              {t('quotation.action.send')}
            </Button>
            <DownloadPdfButton documentId={savedDocument?.id ?? null} title={previewTitle} />
          </div>
        </Card>
      </form>

      <ProductPickerModal
        open={pickerTarget !== null}
        onClose={() => setPickerTarget(null)}
        onSelect={(product: Product) => {
          if (pickerTarget) selectProduct(pickerTarget.index, product)
          setPickerTarget(null)
        }}
      />
    </div>
  )
}

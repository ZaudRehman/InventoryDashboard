import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { ProductPickerModal } from '../components/invoicing/ProductPickerModal'
import { useI18n } from '../lib/i18n'
import { computeInvoiceTotals } from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import type { CustomerOption, InvoiceLineInput, Product } from '../types/database'

type DraftLine = {
  key: string
  product: Product | null
  description: string
  quantity: string
  price: string
  discount: string
  vatRate: string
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
  }
}

export function QuotationEditorPage() {
  const { id } = useParams<{ id: string }>()
  const revising = Boolean(id)
  const { t, language } = useI18n()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const [customerId, setCustomerId] = useState('')
  const [showNewCustomer, setShowNewCustomer] = useState(false)
  const [newCustomer, setNewCustomer] = useState({ name: '', name_ar: '', vat_number: '', email: '', phone: '' })
  const [lines, setLines] = useState<DraftLine[]>([newLine()])
  const [discount, setDiscount] = useState('0')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState('')
  const [validUntil, setValidUntil] = useState('')
  const [pickerIndex, setPickerIndex] = useState<number | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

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

  useEffect(() => {
    const detail = source.data
    if (!detail || !catalogue.data) return
    setCustomerId(detail.document.customer_id)
    setNotes(detail.document.notes ?? '')
    setTerms(detail.document.terms ?? '')
    setDiscount(
      String(detail.document.discount - detail.lines.reduce((sum, line) => sum + line.discount, 0)),
    )
    setValidUntil(detail.document.valid_until ?? '')
    setLines(
      detail.lines.map((line) => ({
        key: crypto.randomUUID(),
        product: catalogue.data.find((product) => product.id === line.product_id) ?? null,
        description: line.description,
        quantity: String(line.quantity),
        price: String(line.unit_price),
        discount: String(line.discount),
        vatRate: String(line.vat_rate),
      })),
    )
  }, [source.data, catalogue.data])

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
      setCustomerId(customer.id)
      setShowNewCustomer(false)
      setNewCustomer({ name: '', name_ar: '', vat_number: '', email: '', phone: '' })
      showToast(t('invoice.customer.created'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const save = useMutation({
    mutationFn: async (): Promise<{ id: string; number: string }> => {
      const payload: InvoiceLineInput[] = lines.map((line) => ({
        product_id: line.product!.id,
        description: line.description || line.product!.name,
        quantity: Number(line.quantity),
        unit_price: Number(line.price),
        discount: Number(line.discount || 0),
        vat_rate: Number(line.vatRate || settings.data?.vat_rate || 15),
      }))
      const response = revising
        ? await supabase.rpc('revise_quotation', {
            p_id: id ?? '',
            p_lines: payload,
            p_discount: Number(discount || 0),
            p_notes: notes || undefined,
            p_terms: terms || undefined,
            p_valid_until: validUntil || undefined,
          })
        : await supabase.rpc('create_quotation', {
            p_customer_id: customerId,
            p_lines: payload,
            p_discount: Number(discount || 0),
            p_notes: notes || undefined,
            p_terms: terms || undefined,
            p_valid_until: validUntil || undefined,
          })
      if (response.error) throw response.error
      return response.data
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['quotations'] })
      void queryClient.invalidateQueries({ queryKey: ['document', id] })
      showToast(
        t(revising ? 'quotation.action.revised' : 'quotation.editor.created', {
          number: result.number,
        }),
        'success',
      )
      navigate(`/quotations/${result.id}`)
    },
    onError: () => setFormError('invoice.editor.validation'),
  })

  const currency = settings.data?.currency ?? 'SAR'
  const defaultVat = settings.data?.vat_rate ?? 15
  const computedLines: InvoiceLineInput[] = lines.map((line) => ({
    product_id: line.product?.id ?? '',
    quantity: Number(line.quantity || 0),
    unit_price: Number(line.price || 0),
    discount: Number(line.discount || 0),
    vat_rate: Number(line.vatRate || defaultVat),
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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)
    if (
      !customerId ||
      lines.some((line) => !line.product || !(Number(line.quantity) > 0) || !(Number(line.price) >= 0)) ||
      !totals
    ) {
      setFormError('invoice.editor.validation')
      return
    }
    save.mutate()
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to="/quotations" className="text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
          ← {t('quotation.back')}
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-[var(--ink)]">
          {t(revising ? 'quotation.revise.title' : 'quotation.new')}
        </h1>
      </div>

      <form onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-6">
          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.field.customer')}</h2>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <label className="flex min-w-64 flex-1 flex-col gap-1">
                <span className="text-xs font-medium">{t('invoice.field.customer')}</span>
                <select
                  value={customerId}
                  onChange={(event) => setCustomerId(event.target.value)}
                  className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
                >
                  <option value="">{t('invoice.customer.select')}</option>
                  {customers.data?.map((customer: CustomerOption) => (
                    <option key={customer.id} value={customer.id}>{customer.name_ar || customer.name}</option>
                  ))}
                </select>
              </label>
              <Button variant="secondary" onClick={() => setShowNewCustomer((value) => !value)}>
                {t('invoice.customer.new')}
              </Button>
            </div>
            {showNewCustomer ? (
              <div className="mt-4 grid gap-3 rounded-lg border border-[var(--line)] p-4 sm:grid-cols-2 border-[var(--line-strong)]">
                <TextField label="invoice.customer.name" value={newCustomer.name} onChange={(event) => setNewCustomer((v) => ({ ...v, name: event.target.value }))} />
                <TextField label="invoice.customer.nameAr" value={newCustomer.name_ar} onChange={(event) => setNewCustomer((v) => ({ ...v, name_ar: event.target.value }))} />
                <TextField label="invoice.customer.vat" value={newCustomer.vat_number} onChange={(event) => setNewCustomer((v) => ({ ...v, vat_number: event.target.value }))} />
                <TextField label="invoice.customer.email" type="email" value={newCustomer.email} onChange={(event) => setNewCustomer((v) => ({ ...v, email: event.target.value }))} />
                <TextField label="invoice.customer.phone" value={newCustomer.phone} onChange={(event) => setNewCustomer((v) => ({ ...v, phone: event.target.value }))} />
                <div className="flex items-end">
                  <Button variant="secondary" loading={createCustomer.isPending} disabled={!newCustomer.name.trim()} onClick={() => createCustomer.mutate()}>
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
              {lines.map((line, index) => (
                <div key={line.key} className="rounded-xl border border-[var(--line)] p-4 border-[var(--line-strong)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p dir="auto" className="font-medium text-[var(--ink)]">
                        {line.product ? `${line.product.brand} — ${line.product.name}` : t('invoice.line.product')}
                      </p>
                      {line.product ? (
                        <p className="text-xs text-[var(--faint)]">{t('quotation.availability', { count: line.product.quantity })}</p>
                      ) : null}
                    </div>
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={() => setPickerIndex(index)}>{t('invoice.line.product')}</Button>
                      <Button variant="ghost" disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, i) => i !== index))}>
                        {t('invoice.line.remove')}
                      </Button>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <TextField label="invoice.line.description" value={line.description} onChange={(event) => updateLine(index, { description: event.target.value })} />
                    <TextField label="invoice.line.quantity" type="number" value={line.quantity} onChange={(event) => updateLine(index, { quantity: event.target.value })} />
                    <TextField label="invoice.line.price" type="number" value={line.price} onChange={(event) => updateLine(index, { price: event.target.value })} />
                    <TextField label="invoice.line.discount" type="number" value={line.discount} onChange={(event) => updateLine(index, { discount: event.target.value })} />
                    <TextField label="invoice.line.vat" type="number" value={line.vatRate || String(defaultVat)} onChange={(event) => updateLine(index, { vatRate: event.target.value })} />
                  </div>
                  <p className="mt-3 text-end text-sm font-semibold tabular-nums">{formatMoney(totals?.lineTotals[index] ?? 0, language, currency)}</p>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label="invoice.field.notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
              <TextField label="invoice.field.terms" value={terms} onChange={(event) => setTerms(event.target.value)} />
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
                className="min-h-11 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
              />
              <span className="text-xs text-[var(--faint)]">{t('quotation.validity.help')}</span>
            </label>
          </div>
          <dl className="mt-5 space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.subtotal')}</dt><dd className="tabular-nums">{formatMoney(totals?.subtotal ?? 0, language, currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.discount')}</dt><dd className="tabular-nums">− {formatMoney(totals?.discount ?? 0, language, currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.vat')}</dt><dd className="tabular-nums">{formatMoney(totals?.vatAmount ?? 0, language, currency)}</dd></div>
            <div className="flex justify-between border-t border-[var(--line)] pt-2 text-base font-bold border-[var(--line-strong)]"><dt>{t('invoice.field.total')}</dt><dd className="tabular-nums">{formatMoney(totals?.total ?? 0, language, currency)}</dd></div>
          </dl>
          {formError ? <div className="mt-4"><Alert tone="error">{t(formError as 'invoice.editor.validation')}</Alert></div> : null}
          <Button type="submit" className="mt-5 w-full" loading={save.isPending}>
            {t(revising ? 'quotation.action.revise' : 'quotation.new')}
          </Button>
        </Card>
      </form>

      <ProductPickerModal
        open={pickerIndex !== null}
        onClose={() => setPickerIndex(null)}
        onSelect={(product: Product) => {
          if (pickerIndex !== null) {
            updateLine(pickerIndex, {
              product,
              description: product.name,
              price: product.unit_price === null ? '' : String(product.unit_price),
              vatRate: '',
            })
          }
        }}
      />
    </div>
  )
}

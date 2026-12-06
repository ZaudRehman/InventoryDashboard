import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Button } from '../components/ui/Button'
import { Modal } from '../components/ui/Modal'
import { PageHeader } from '../components/layout/PageHeader'
import { InvoiceStatusChips } from '../components/invoicing/InvoiceStatusChips'
import { DownloadPdfButton } from '../components/invoicing/DownloadPdfButton'
import { Card } from '../components/ui/Card'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import {
  DELIVERY_STATUS_KEY,
  DOCUMENT_STATUS_KEY,
  PAYMENT_METHOD_KEY,
} from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type {
  DeliveryStatus,
  DocumentStatus,
  DocumentSummary,
  PaymentMethod,
  PaymentStatus,
} from '../types/database'

const INVOICE_STATUSES: DocumentStatus[] = ['draft', 'issued', 'paid', 'part_paid', 'void']

function filterNumber(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

const PAYMENT_KEY: Record<PaymentStatus, TranslationKey> = {
  unpaid: 'invoice.payment.unpaid',
  part_paid: 'invoice.payment.part_paid',
  paid: 'invoice.payment.paid',
  overpaid: 'invoice.payment.overpaid',
  credit_balance: 'invoice.payment.creditBalance',
}

export function InvoicesPage() {
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const canCreate = hasPermission(role, 'documents.create')
  const canWrite = hasPermission(role, 'documents.create')
  const canDeliver = hasPermission(role, 'stock.write')

  const [search, setSearch] = useState('')
  const [customer, setCustomer] = useState('')
  const [status, setStatus] = useState<DocumentStatus | ''>('')
  const [payment, setPayment] = useState<PaymentStatus | ''>('')
  const [delivery, setDelivery] = useState<DeliveryStatus | ''>('')
  const [salesman, setSalesman] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [min, setMin] = useState('')
  const [max, setMax] = useState('')
  const [page, setPage] = useState(0)
  const [paymentDoc, setPaymentDoc] = useState<DocumentSummary | null>(null)
  const [deliveryDoc, setDeliveryDoc] = useState<DocumentSummary | null>(null)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('bank_transfer')
  const [reference, setReference] = useState('')

  const documents = useQuery({
    queryKey: ['invoices', search, customer, status, payment, delivery, salesman, from, to, min, max, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_documents', {
        p_type: 'invoice',
        p_status: status || null,
        p_customer_id: customer || null,
        p_search: search,
        p_from: from || null,
        p_to: to || null,
        p_min_amount: filterNumber(min),
        p_max_amount: filterNumber(max),
        p_payment_status: payment || null,
        p_delivery_status: delivery || null,
        p_salesman_id: salesman || null,
        p_limit: 50,
        p_offset: page * 50,
      })
      if (error) throw error
      return data
    },
    placeholderData: keepPreviousData,
  })

  const customers = useQuery({
    queryKey: ['customers'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_customers', { p_search: '' })
      if (error) throw error
      return data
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

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  const recordPayment = useMutation({
    mutationFn: async () => {
      if (!paymentDoc) return
      const { error } = await supabase.rpc('record_payment', {
        p_document_id: paymentDoc.id,
        p_amount: Number(amount),
        p_method: method,
        p_reference: reference || undefined,
      })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
      setPaymentDoc(null)
      setAmount('')
      setReference('')
      showToast(t('invoice.payment.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const updateDelivery = useMutation({
    mutationFn: async (next: DeliveryStatus) => {
      if (!deliveryDoc) return
      const { error } = await supabase.rpc('update_delivery', {
        p_document_id: deliveryDoc.id,
        p_status: next,
      })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['invoices'] })
      setDeliveryDoc(null)
      showToast(t('invoice.delivery.updated'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  function clearFilters() {
    setSearch('')
    setCustomer('')
    setStatus('')
    setPayment('')
    setDelivery('')
    setSalesman('')
    setFrom('')
    setTo('')
    setMin('')
    setMax('')
    setPage(0)
  }


  return (
    <div className="space-y-8">
      <PageHeader
        index="04"
        eyebrow="Documents"
        title={t('invoice.title')}
        subtitle={t('invoice.subtitle')}
        actions={
          <>
            <ButtonLink to="/jobs" variant="secondary">{t('jobs.title')}</ButtonLink>
            {canCreate ? <ButtonLink to="/invoices/new">{t('invoice.new')}</ButtonLink> : null}
          </>
        }
      />

      {documents.isError ? <Alert tone="error">{documents.error.message}</Alert> : null}

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('dashboard.filters.search')}</span>
            <input
              type="search"
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(0) }}
              className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-[13px]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.customer')}</span>
            <select value={customer} onChange={(event) => { setCustomer(event.target.value); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              <option value="">{t('invoice.list.customer')}</option>
              {customers.data?.map((entry) => <option key={entry.id} value={entry.id}>{entry.name_ar || entry.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('common.status')}</span>
            <select value={status} onChange={(event) => { setStatus(event.target.value as DocumentStatus | ''); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              <option value="">{t('invoice.list.status')}</option>
              {INVOICE_STATUSES.map((key) => <option key={key} value={key}>{t(DOCUMENT_STATUS_KEY[key])}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.filterPayment')}</span>
            <select value={payment} onChange={(event) => { setPayment(event.target.value as PaymentStatus | ''); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              <option value="">{t('invoice.list.filterPayment')}</option>
              {(Object.keys(PAYMENT_KEY) as PaymentStatus[]).map((key) => <option key={key} value={key}>{t(PAYMENT_KEY[key])}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.filterDelivery')}</span>
            <select value={delivery} onChange={(event) => { setDelivery(event.target.value as DeliveryStatus | ''); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              <option value="">{t('invoice.list.filterDelivery')}</option>
              {(Object.keys(DELIVERY_STATUS_KEY) as DeliveryStatus[]).map((key) => <option key={key} value={key}>{t(DELIVERY_STATUS_KEY[key])}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.salesman')}</span>
            <select value={salesman} onChange={(event) => { setSalesman(event.target.value); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              <option value="">{t('invoice.list.salesman')}</option>
              {salesmen.data?.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.from')}</span>
            <input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.to')}</span>
            <input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.min')}</span>
            <input type="number" value={min} onChange={(event) => { setMin(event.target.value); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.max')}</span>
            <input type="number" value={max} onChange={(event) => { setMax(event.target.value); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]" />
          </label>
        </div>
        <div className="mt-4 flex justify-end">
          <Button variant="ghost" onClick={clearFilters}>{t('invoice.list.clear')}</Button>
        </div>
      </Card>

      <Card className="overflow-hidden !p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4 text-[12px]">
          <span className="num text-[var(--faint)]">{documents.data?.count ?? 0} {t('invoice.title')}</span>
          <span className="font-semibold">
            {t('invoice.list.totalAmount')}: {formatMoney(documents.data?.totals?.amount ?? 0, language, settings.data?.currency ?? 'SAR')}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[64rem] text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.number')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.date')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.customer')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.status')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.total')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.list.balance')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {(documents.data?.items ?? []).map((doc) => (
                <tr key={doc.id} className="border-t border-[var(--line)]">
                  <td className="px-3 py-3">
                    <Link to={`/invoices/${doc.id}`} className="font-medium text-[var(--accent)] hover:underline">{doc.number}</Link>
                  </td>
                  <td className="px-3 py-3">{formatDate(doc.issue_date, language)}</td>
                  <td dir="auto" className="px-3 py-3">{doc.customer_name_ar || doc.customer_name}</td>
                  <td className="px-3 py-3"><InvoiceStatusChips doc={doc} compact /></td>
                  <td className="px-3 py-3 tabular-nums">{formatMoney(doc.total, language, settings.data?.currency ?? 'SAR')}</td>
                  <td className="px-3 py-3 tabular-nums">{formatMoney(doc.balance, language, settings.data?.currency ?? 'SAR')}</td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-2">
                      <ButtonLink to={`/invoices/${doc.id}`} variant="secondary">{t('invoice.list.open')}</ButtonLink>
                      <DownloadPdfButton documentId={doc.id} title={t('invoice.list.download')} />
                      {canWrite && doc.status === 'issued' && doc.payment_status !== 'paid' ? (
                        <Button variant="secondary" onClick={() => { setPaymentDoc(doc); setAmount(String(doc.balance)); setReference('') }}>{t('invoice.list.recordPayment')}</Button>
                      ) : null}
                      {canDeliver && doc.status === 'issued' ? (
                        <Button variant="secondary" onClick={() => setDeliveryDoc(doc)}>{t('invoice.list.markDelivered')}</Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {(documents.data?.items.length ?? 0) === 0 ? (
                <tr><td colSpan={7} className="px-3 py-10 text-center text-[var(--faint)]">{documents.isLoading ? t('common.loading') : t('invoice.list.empty')}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-4 py-3 text-xs">
          <Button variant="secondary" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>{t('dashboard.pagination.prev')}</Button>
          <span>{page + 1} / {Math.max(1, Math.ceil((documents.data?.count ?? 0) / 50))}</span>
          <Button variant="secondary" disabled={page >= Math.ceil((documents.data?.count ?? 0) / 50) - 1} onClick={() => setPage((current) => current + 1)}>{t('dashboard.pagination.next')}</Button>
        </div>
      </Card>

      <Modal open={paymentDoc !== null} title={t('invoice.list.recordPayment')} onClose={() => setPaymentDoc(null)}>
        <div className="space-y-3">
          <TextField label="invoice.payment.amount" type="number" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.payment.method')}</span>
            <select value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              {(Object.keys(PAYMENT_METHOD_KEY) as PaymentMethod[]).map((key) => <option key={key} value={key}>{t(PAYMENT_METHOD_KEY[key])}</option>)}
            </select>
          </label>
          <TextField label="invoice.payment.reference" value={reference} onChange={(event) => setReference(event.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setPaymentDoc(null)}>{t('common.cancel')}</Button>
            <Button loading={recordPayment.isPending} disabled={!(Number(amount) > 0)} onClick={() => recordPayment.mutate()}>{t('common.save')}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={deliveryDoc !== null} title={t('invoice.delivery.status')} onClose={() => setDeliveryDoc(null)}>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(DELIVERY_STATUS_KEY) as DeliveryStatus[]).map((key) => (
            <Button key={key} variant="secondary" disabled={updateDelivery.isPending} onClick={() => updateDelivery.mutate(key)}>{t(DELIVERY_STATUS_KEY[key])}</Button>
          ))}
        </div>
      </Modal>
    </div>
  )
}

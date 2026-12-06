import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { PageHeader } from '../components/layout/PageHeader'
import { DocumentPdfPanel } from '../components/invoicing/DocumentPdfPanel'
import { DownloadPdfButton } from '../components/invoicing/DownloadPdfButton'
import { InvoiceStatusChips } from '../components/invoicing/InvoiceStatusChips'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { Modal } from '../components/ui/Modal'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import {
  DELIVERY_STATUS_KEY,
  PAYMENT_METHOD_KEY,
} from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type {
  DeliveryStatus,
  Payment,
  PaymentMethod,
} from '../types/database'

type Tab = 'overview' | 'payments' | 'delivery' | 'credits' | 'history'

export function InvoiceDetailPage() {
  const { id = '' } = useParams<{ id: string }>()
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const canPay = hasPermission(role, 'documents.create')
  const canVoid = hasPermission(role, 'settings.write')
  const canDeliver = canPay || hasPermission(role, 'stock.write')

  const [tab, setTab] = useState<Tab>('overview')
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [reference, setReference] = useState('')
  const [deliveryStatus, setDeliveryStatus] = useState<DeliveryStatus>('not_delivered')
  const [deliveryRemarks, setDeliveryRemarks] = useState('')
  const [voidOpen, setVoidOpen] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [creditOpen, setCreditOpen] = useState(false)
  const [creditReason, setCreditReason] = useState('')
  const [creditNumber, setCreditNumber] = useState('')
  const [creditQuantities, setCreditQuantities] = useState<Record<string, string>>({})
  const [creditReturn, setCreditReturn] = useState<Record<string, boolean>>({})
  const [reverseTarget, setReverseTarget] = useState<Payment | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [refundOpen, setRefundOpen] = useState(false)
  const [refundAmount, setRefundAmount] = useState('')
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash')
  const [refundReference, setRefundReference] = useState('')

  const documentQuery = useQuery({
    queryKey: ['document', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document', { p_id: id })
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

  const jobs = useQuery({
    queryKey: ['document-jobs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('jobs')
        .select('*')
        .eq('document_id', id)
        .order('created_at', { ascending: false })
        .limit(5)
      if (error) throw error
      return data
    },
  })

  const files = useQuery({
    queryKey: ['document-files', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('document_files')
        .select('*')
        .eq('document_id', id)
        .eq('kind', 'pdf')
        .maybeSingle()
      if (error) throw error
      return data
    },
  })

  const audit = useQuery({
    queryKey: ['document-audit', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('audit_log')
        .select('*')
        .eq('record_id', id)
        .order('created_at', { ascending: false })
        .limit(50)
      if (error) throw error
      return data
    },
  })

  const detail = documentQuery.data
  const doc = detail?.document
  const currency = settings.data?.currency ?? 'SAR'

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['document', id] })
    void queryClient.invalidateQueries({ queryKey: ['invoices'] })
    void queryClient.invalidateQueries({ queryKey: ['inventory'] })
    void queryClient.invalidateQueries({ queryKey: ['document-jobs', id] })
    void queryClient.invalidateQueries({ queryKey: ['document-files', id] })
    void queryClient.invalidateQueries({ queryKey: ['document-audit', id] })
  }

  const payment = useMutation({
    mutationFn: async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const { error } = await supabase.rpc('record_payment', {
        p_document_id: id,
        p_amount: Number(amount),
        p_method: method,
        p_reference: reference || undefined,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setAmount('')
      setReference('')
      showToast(t('invoice.payment.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const delivery = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('update_delivery', {
        p_document_id: id,
        p_status: deliveryStatus,
        p_remarks: deliveryRemarks || undefined,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      showToast(t('product.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const voidInvoice = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('void_invoice', { p_id: id, p_reason: voidReason })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setVoidOpen(false)
      setVoidReason('')
      showToast(t('invoice.void.success'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const creditNote = useMutation({
    mutationFn: async () => {
      const lines = (detail?.lines ?? [])
        .filter((line) => Number(creditQuantities[line.id] ?? 0) > 0)
        .map((line) => ({
          line_id: line.id,
          quantity: Number(creditQuantities[line.id]),
          return_to_stock: Boolean(creditReturn[line.id]),
        }))
      if (lines.length === 0) throw new Error(t('invoice.editor.validation'))
      const { data: result, error } = await supabase.rpc('create_credit_note', {
        p_invoice_id: id,
        p_lines: lines,
        p_reason: creditReason,
        p_number: creditNumber.trim(),
      })
      if (error) throw error
      return result
    },
    onSuccess: (result) => {
      invalidate()
      setCreditOpen(false)
      setCreditReason('')
      setCreditNumber('')
      setCreditQuantities({})
      setCreditReturn({})
      showToast(t('invoice.credit.success', { number: result.number }), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const reversePayment = useMutation({
    mutationFn: async () => {
      if (!reverseTarget) return
      const { error } = await supabase.rpc('reverse_payment', {
        p_payment_id: reverseTarget.id,
        p_reason: reverseReason,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setReverseTarget(null)
      setReverseReason('')
      showToast(t('product.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const recordRefund = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('record_refund', {
        p_invoice_id: id,
        p_amount: Number(refundAmount),
        p_method: refundMethod,
        p_reference: refundReference || undefined,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setRefundOpen(false)
      setRefundAmount('')
      setRefundReference('')
      showToast(t('invoice.payment.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const printCopy = useMutation({
    mutationFn: async (value: boolean) => {
      const { error } = await supabase.rpc('set_document_print_copy', { p_id: id, p_value: value })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      showToast(t('product.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  if (documentQuery.isLoading) return <p className="text-sm text-[var(--faint)]">{t('common.loading')}</p>
  if (!detail || !doc) return <Alert tone="error">{t('invoice.notFound')}</Alert>

  const paid = detail.payments.reduce((sum, entry) => sum + Number(entry.amount), 0)
  const balance = Number(doc.balance ?? Math.max(0, Number(doc.total) - paid))
  const canModify = doc.status === 'issued'
  const hasPayments = detail.payments.length > 0
  const zatcaBlocked = doc.zatca_status === 'cleared' || doc.zatca_status === 'reported'
  const activeJob = jobs.data?.find((job) => ['queued', 'running', 'failed'].includes(job.status))
  const pdfStatus = files.data
    ? 'done'
    : activeJob?.status === 'failed'
      ? 'failed'
      : activeJob
        ? 'preparing'
        : 'none'

  return (
    <div className="space-y-8">
      <PageHeader
        index="04.1"
        eyebrow="Documents"
        title={t('invoice.detail.title', { number: doc.number })}
        subtitle={formatDate(doc.issue_date, language)}
        actions={
          <>
            <Link to="/invoices" className="text-[12px] text-[var(--muted)] hover:text-[var(--ink)]">
              ← {t('invoice.back')}
            </Link>
            <DownloadPdfButton
              documentId={id}
              title={t('invoice.printTitle')}
            />
            {canVoid && canModify && !hasPayments && !zatcaBlocked ? (
              <Button variant="danger" onClick={() => setVoidOpen(true)}>{t('invoice.void')}</Button>
            ) : null}
            {canPay && canModify ? (
              <Button variant="secondary" onClick={() => setCreditOpen(true)}>{t('invoice.credit')}</Button>
            ) : null}
            {canPay && Number(doc.refund_due ?? 0) > 0 ? (
              <Button variant="secondary" onClick={() => { setRefundAmount(String(doc.refund_due)); setRefundReference(''); setRefundOpen(true) }}>
                {t('invoice.recordRefund')}
              </Button>
            ) : null}
            <details className="relative">
              <summary className="inline-flex min-h-10 cursor-pointer list-none items-center rounded-sm border border-[var(--line-strong)] px-4 text-[13px]">
                {t('invoice.detail.more')}
              </summary>
              <div className="absolute end-0 z-20 mt-1 w-56 border border-[var(--line)] bg-[var(--surface)] p-1 shadow-sm">
                <Button
                  variant="ghost"
                  className="w-full justify-start"
                  disabled={printCopy.isPending}
                  onClick={() => printCopy.mutate(!doc.print_copy)}
                >
                  {t('invoice.detail.printCopy')}
                </Button>
                <Button variant="ghost" className="w-full justify-start" title="Email delivery is not configured" disabled>
                  {t('invoice.detail.email')}
                </Button>
              </div>
            </details>
          </>
        }
      />

      <InvoiceStatusChips doc={doc} />

      <div className="flex gap-4 border-b border-[var(--line)]">
        {(['overview', 'payments', 'delivery', 'credits', 'history'] as Tab[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={cnTab(tab === key)}
          >
            {t(`invoice.detail.tabs.${key}` as TranslationKey)}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
          <Card>
            <h2 className="section-title">{t('invoice.detail.lines')}</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="bg-[var(--surface-2)] text-xs font-semibold">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-start">{t('invoice.print.item')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('invoice.print.qty')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('invoice.print.unitPrice')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('invoice.print.discount')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('invoice.print.vat')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('invoice.print.amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.lines.map((line) => (
                    <tr key={line.id} className="border-t border-[var(--line)]">
                      <td dir="auto" className="px-3 py-2">{line.description}</td>
                      <td className="px-3 py-2 tabular-nums">{line.quantity}</td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(line.unit_price, language, currency)}</td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(line.discount, language, currency)}</td>
                      <td className="px-3 py-2 tabular-nums">{line.vat_rate}%</td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(line.line_total, language, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <div className="flex flex-col gap-6">
            <Card>
              <h2 className="section-title">{t('invoice.detail.totals')}</h2>
              <dl className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.subtotal')}</dt><dd className="tabular-nums">{formatMoney(doc.subtotal, language, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.discount')}</dt><dd className="tabular-nums">− {formatMoney(doc.discount, language, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.vat')}</dt><dd className="tabular-nums">{formatMoney(doc.vat_amount, language, currency)}</dd></div>
                <div className="flex justify-between border-t border-[var(--line)] pt-2 text-base font-bold"><dt>{t('invoice.field.total')}</dt><dd className="tabular-nums">{formatMoney(doc.total, language, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.paidAmount')}</dt><dd className="tabular-nums">{formatMoney(paid, language, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.creditNoteTotal')}</dt><dd className="tabular-nums">{formatMoney(Number(doc.credit_note_total ?? 0), language, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.balance')}</dt><dd className="tabular-nums">{formatMoney(balance, language, currency)}</dd></div>
                {Number(doc.refund_due ?? 0) > 0 ? (
                  <div className="flex justify-between text-[var(--warn)]"><dt>{t('invoice.refundDue')}</dt><dd className="tabular-nums">{formatMoney(Number(doc.refund_due), language, currency)}</dd></div>
                ) : null}
              </dl>
            </Card>
            <Card>
              <h2 className="section-title">{t('invoice.printTitle')}</h2>
              <p className="mt-3 text-[12px]">
                {pdfStatus === 'done'
                  ? t('invoice.list.download')
                  : pdfStatus === 'failed'
                    ? t('invoice.pdf.failed')
                    : pdfStatus === 'preparing'
                      ? t('invoice.pdf.preparing')
                      : t('invoice.print')}
              </p>
              <div className="mt-4">
                <DocumentPdfPanel documentId={id} number={doc.number} title={t('invoice.printTitle')} />
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === 'payments' ? (
        <Card>
          <h2 className="section-title">{t('invoice.detail.tabs.payments')}</h2>
          <ul className="mt-4 divide-y divide-[var(--line)]">
            {detail.payments.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-[13px]">
                <span>
                  {formatDate(entry.paid_at, language, { dateStyle: 'medium', timeStyle: 'short' })} · {t(PAYMENT_METHOD_KEY[entry.method])}
                  {entry.is_reversal ? ` · ${t('invoice.payment.reverse')}` : ''}
                </span>
                <span className="flex items-center gap-3">
                  <span className="font-semibold tabular-nums">{formatMoney(entry.amount, language, currency)}</span>
                  {canVoid && !entry.is_reversal && !detail.payments.some((item) => item.reversal_of === entry.id) ? (
                    <Button variant="ghost" onClick={() => { setReverseTarget(entry); setReverseReason('') }}>
                      {t('invoice.payment.reverse')}
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          {detail.payments.length === 0 ? <p className="mt-4 text-[12px] text-[var(--faint)]">{t('common.noResults')}</p> : null}
          {canPay && canModify ? (
            <form onSubmit={(event) => void payment.mutate(event)} className="mt-6 grid gap-3 sm:grid-cols-2">
              <TextField label="invoice.payment.amount" type="number" value={amount} onChange={(event) => setAmount(event.target.value)} />
              <label className="flex flex-col gap-1">
                <span className="eyebrow">{t('invoice.payment.method')}</span>
                <select value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
                  {(Object.keys(PAYMENT_METHOD_KEY) as PaymentMethod[]).map((key) => <option key={key} value={key}>{t(PAYMENT_METHOD_KEY[key])}</option>)}
                </select>
              </label>
              <TextField label="invoice.payment.reference" value={reference} onChange={(event) => setReference(event.target.value)} />
              <div className="flex items-end"><Button type="submit" loading={payment.isPending} disabled={!(Number(amount) > 0)}>{t('invoice.payment.record')}</Button></div>
            </form>
          ) : null}
        </Card>
      ) : null}

      {tab === 'delivery' ? (
        <Card>
          <h2 className="section-title">{t('invoice.delivery.status')}</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="eyebrow">{t('invoice.delivery.status')}</span>
              <select value={deliveryStatus} onChange={(event) => setDeliveryStatus(event.target.value as DeliveryStatus)} disabled={!canDeliver || delivery.isPending} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
                {(Object.keys(DELIVERY_STATUS_KEY) as DeliveryStatus[]).map((key) => <option key={key} value={key}>{t(DELIVERY_STATUS_KEY[key])}</option>)}
              </select>
            </label>
            <TextField label="invoice.delivery.remarks" value={deliveryRemarks} onChange={(event) => setDeliveryRemarks(event.target.value)} disabled={!canDeliver || delivery.isPending} />
          </div>
          <div className="mt-4"><Button variant="secondary" disabled={!canDeliver} loading={delivery.isPending} onClick={() => delivery.mutate()}>{t('invoice.delivery.update')}</Button></div>
        </Card>
      ) : null}

      {tab === 'credits' ? (
        <Card>
          <h2 className="section-title">{t('invoice.detail.tabs.credits')}</h2>
          <p className="mt-3 text-[12px] text-[var(--muted)]">{t('invoice.credit.keepHistory')}</p>
        </Card>
      ) : null}

      {tab === 'history' ? (
        <Card>
          <h2 className="section-title">{t('invoice.detail.tabs.history')}</h2>
          {audit.isError ? <p className="mt-3 text-[12px] text-[var(--faint)]">{t('auth.error.permission')}</p> : null}
          <ul className="mt-4 divide-y divide-[var(--line)]">
            {(audit.data ?? []).map((entry) => (
              <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-2 text-[12px]">
                <span>{String((entry as { action?: string }).action ?? '')}</span>
                <span className="num text-[var(--faint)]">{formatDate(entry.created_at, language, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <ConfirmDialog
        open={voidOpen}
        title={t('invoice.void.title')}
        confirmLabel={t('invoice.void.confirm')}
        cancelLabel={t('common.cancel')}
        danger
        busy={voidInvoice.isPending}
        onCancel={() => setVoidOpen(false)}
        onConfirm={() => voidInvoice.mutate()}
      >
        <p className="mb-3 text-[13px] text-[var(--muted)]">{t('invoice.void.confirmBody', { number: doc.number })}</p>
        <TextField label="invoice.void.reason" value={voidReason} onChange={(event) => setVoidReason(event.target.value)} />
      </ConfirmDialog>

      <Modal open={creditOpen} title={t('invoice.credit.title')} onClose={() => setCreditOpen(false)}>
        <div className="flex flex-col gap-3">
          <TextField label="invoice.credit.number" value={creditNumber} onChange={(event) => setCreditNumber(event.target.value)} />
          <TextField label="invoice.credit.reason" value={creditReason} onChange={(event) => setCreditReason(event.target.value)} />
          {detail.lines.map((line) => (
            <div key={line.id} className="grid gap-2 sm:grid-cols-[1fr_100px_140px]">
              <TextField
                label="invoice.credit.quantity"
                type="number"
                value={creditQuantities[line.id] ?? '0'}
                onChange={(event) => setCreditQuantities((current) => ({ ...current, [line.id]: event.target.value }))}
                hint={`${line.description} · ${line.quantity}`}
              />
              <label className="flex items-end gap-2 pb-2 text-[12px]">
                <input type="checkbox" checked={Boolean(creditReturn[line.id])} onChange={(event) => setCreditReturn((current) => ({ ...current, [line.id]: event.target.checked }))} />
                {t('invoice.credit.returnToStock')}
              </label>
            </div>
          ))}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreditOpen(false)}>{t('common.cancel')}</Button>
            <Button loading={creditNote.isPending} disabled={!creditNumber.trim() || !creditReason.trim()} onClick={() => creditNote.mutate()}>{t('invoice.credit.create')}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={refundOpen} title={t('invoice.recordRefund')} onClose={() => setRefundOpen(false)}>
        <div className="space-y-3">
          <TextField label="invoice.payment.amount" type="number" value={refundAmount} onChange={(event) => setRefundAmount(event.target.value)} />
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.payment.method')}</span>
            <select value={refundMethod} onChange={(event) => setRefundMethod(event.target.value as PaymentMethod)} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              {(Object.keys(PAYMENT_METHOD_KEY) as PaymentMethod[]).map((key) => <option key={key} value={key}>{t(PAYMENT_METHOD_KEY[key])}</option>)}
            </select>
          </label>
          <TextField label="invoice.payment.reference" value={refundReference} onChange={(event) => setRefundReference(event.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRefundOpen(false)}>{t('common.cancel')}</Button>
            <Button loading={recordRefund.isPending} disabled={!(Number(refundAmount) > 0)} onClick={() => recordRefund.mutate()}>{t('common.save')}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={reverseTarget !== null} title={t('invoice.payment.reverse')} onClose={() => setReverseTarget(null)}>
        <TextField label="invoice.payment.reversalReason" value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setReverseTarget(null)}>{t('common.cancel')}</Button>
          <Button loading={reversePayment.isPending} disabled={!reverseReason.trim()} onClick={() => reversePayment.mutate()}>{t('invoice.payment.reverse')}</Button>
        </div>
      </Modal>
    </div>
  )
}

function cnTab(active: boolean): string {
  return [
    'min-h-11 border-b-2 px-3 text-[13px] transition-colors',
    active
      ? 'border-[var(--ink)] font-medium text-[var(--ink)]'
      : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]',
  ].join(' ')
}

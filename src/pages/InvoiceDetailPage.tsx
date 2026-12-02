import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Card } from '../components/ui/Card'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { DELIVERY_STATUS_KEY, DOCUMENT_STATUS_KEY, PAYMENT_METHOD_KEY } from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { DeliveryStatus, PaymentMethod } from '../types/database'

export function InvoiceDetailPage() {
  const { id = '' } = useParams<{ id: string }>()
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const canPay = hasPermission(role, 'documents.create')
  const canVoid = hasPermission(role, 'settings.write')
  const canDeliver = canPay || hasPermission(role, 'stock.write')

  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [reference, setReference] = useState('')
  const [deliveryStatus, setDeliveryStatus] = useState<DeliveryStatus>('not_delivered')
  const [deliveryRemarks, setDeliveryRemarks] = useState('')
  const [voidOpen, setVoidOpen] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [creditOpen, setCreditOpen] = useState(false)
  const [creditReason, setCreditReason] = useState('')
  const [creditQuantities, setCreditQuantities] = useState<Record<string, string>>({})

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

  const detail = documentQuery.data
  const doc = detail?.document
  const currency = settings.data?.currency ?? 'SAR'

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['document', id] })
    void queryClient.invalidateQueries({ queryKey: ['invoices'] })
    void queryClient.invalidateQueries({ queryKey: ['inventory'] })
    void queryClient.invalidateQueries({ queryKey: ['product-list'] })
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
      showToast(t('invoice.payment.recorded'), 'success')
    },
    onError: () => showToast(t('invoice.payment.invalid'), 'error'),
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
      showToast(t('invoice.delivery.updated'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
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
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const creditNote = useMutation({
    mutationFn: async () => {
      const lines = (detail?.lines ?? [])
        .filter((line) => Number(creditQuantities[line.id] ?? 0) > 0)
        .map((line) => ({ line_id: line.id, quantity: Number(creditQuantities[line.id]) }))
      if (lines.length === 0) throw new Error('no lines')
      const { data: result, error } = await supabase.rpc('create_credit_note', {
        p_invoice_id: id,
        p_lines: lines,
        p_reason: creditReason,
      })
      if (error) throw error
      return result
    },
    onSuccess: (result) => {
      invalidate()
      setCreditOpen(false)
      setCreditReason('')
      setCreditQuantities({})
      showToast(t('invoice.credit.success', { number: result.number }), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  if (documentQuery.isLoading) return <p className="text-sm text-[var(--faint)]">{t('common.loading')}</p>
  if (!detail || !doc) return <Alert tone="error">{t('invoice.notFound')}</Alert>

  const paid = detail.payments.reduce((sum, entry) => sum + entry.amount, 0)
  const balance = Math.max(0, doc.total - paid)
  const canModify =
    doc.status === 'issued' || doc.status === 'paid' || doc.status === 'part_paid'

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/invoices" className="text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
            ← {t('invoice.back')}
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-[var(--ink)]">
            {t('invoice.detail.title', { number: doc.number })}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--muted)]">
            <Badge tone={STATUS_TONE[doc.status]}>{t(DOCUMENT_STATUS_KEY[doc.status] as TranslationKey)}</Badge>
            <span>{formatDate(doc.issue_date, language)}</span>
            {settings.data?.zatca_enabled ? (
              <Badge tone="success">{t('invoice.zatca.enabled')}</Badge>
            ) : (
              <Badge tone="neutral">{t('invoice.zatca.disabledNote')}</Badge>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to={`/invoices/${id}/print`} variant="secondary">
            {t('invoice.print')}
          </ButtonLink>
          {canVoid && canModify ? (
            <Button variant="danger" onClick={() => setVoidOpen(true)}>{t('invoice.void')}</Button>
          ) : null}
          {canPay && canModify ? (
            <Button variant="secondary" onClick={() => setCreditOpen(true)}>{t('invoice.credit')}</Button>
          ) : null}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-6">
          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.detail.lines')}</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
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

          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.detail.payments')}</h2>
            {detail.payments.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--faint)]">{t('common.noResults')}</p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                {detail.payments.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                    <span>{formatDate(entry.paid_at, language, { dateStyle: 'medium', timeStyle: 'short' })} · {t(PAYMENT_METHOD_KEY[entry.method])}</span>
                    <span className="font-semibold tabular-nums">{formatMoney(entry.amount, language, currency)}</span>
                  </li>
                ))}
              </ul>
            )}
            {canPay && canModify ? (
              <form onSubmit={(event) => void payment.mutate(event)} className="mt-5 grid gap-3 sm:grid-cols-2">
                <TextField
                  label="invoice.payment.amount"
                  type="number"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  disabled={payment.isPending}
                />
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium">{t('invoice.payment.method')}</span>
                  <select
                    value={method}
                    onChange={(event) => setMethod(event.target.value as PaymentMethod)}
                    className="min-h-11 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
                  >
                    {(Object.keys(PAYMENT_METHOD_KEY) as PaymentMethod[]).map((key) => (
                      <option key={key} value={key}>{t(PAYMENT_METHOD_KEY[key])}</option>
                    ))}
                  </select>
                </label>
                <TextField
                  label="invoice.field.reference"
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                  disabled={payment.isPending}
                />
                <div className="flex items-end">
                  <Button type="submit" loading={payment.isPending} disabled={!(Number(amount) > 0)}>
                    {t('invoice.payment.record')}
                  </Button>
                </div>
              </form>
            ) : null}
          </Card>
        </div>

        <div className="flex flex-col gap-6">
          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.detail.totals')}</h2>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.subtotal')}</dt><dd className="tabular-nums">{formatMoney(doc.subtotal, language, currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.discount')}</dt><dd className="tabular-nums">− {formatMoney(doc.discount, language, currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.vat')}</dt><dd className="tabular-nums">{formatMoney(doc.vat_amount, language, currency)}</dd></div>
              <div className="flex justify-between border-t border-[var(--line)] pt-2 text-base font-bold border-[var(--line-strong)]"><dt>{t('invoice.field.total')}</dt><dd className="tabular-nums">{formatMoney(doc.total, language, currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.paidAmount')}</dt><dd className="tabular-nums">{formatMoney(paid, language, currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.balance')}</dt><dd className="tabular-nums">{formatMoney(balance, language, currency)}</dd></div>
            </dl>
            <div className="mt-4 border-t border-[var(--line)] pt-4 text-xs text-[var(--muted)] border-[var(--line-strong)] text-[var(--muted)]">
              <p dir="auto" className="font-semibold">{detail.customer.name_ar || detail.customer.name}</p>
              {detail.customer.vat_number ? <p dir="ltr">{t('invoice.print.vatNumber')}: {detail.customer.vat_number}</p> : null}
              {detail.customer.address ? <p dir="auto">{detail.customer.address}</p> : null}
            </div>
          </Card>

          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.delivery.status')}</h2>
            <div className="mt-4 grid gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">{t('invoice.delivery.status')}</span>
                <select
                  value={deliveryStatus}
                  onChange={(event) => setDeliveryStatus(event.target.value as DeliveryStatus)}
                  disabled={!canDeliver || delivery.isPending}
                  className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm disabled:opacity-60 border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
                >
                  {(Object.keys(DELIVERY_STATUS_KEY) as DeliveryStatus[]).map((key) => (
                    <option key={key} value={key}>{t(DELIVERY_STATUS_KEY[key])}</option>
                  ))}
                </select>
              </label>
              <TextField
                label="invoice.delivery.remarks"
                value={deliveryRemarks}
                onChange={(event) => setDeliveryRemarks(event.target.value)}
                disabled={!canDeliver || delivery.isPending}
              />
              <Button variant="secondary" disabled={!canDeliver} loading={delivery.isPending} onClick={() => delivery.mutate()}>
                {t('invoice.delivery.update')}
              </Button>
            </div>
          </Card>
        </div>
      </div>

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
        <TextField label="invoice.void.reason" value={voidReason} onChange={(event) => setVoidReason(event.target.value)} />
      </ConfirmDialog>

      <ConfirmDialog
        open={creditOpen}
        title={t('invoice.credit.title')}
        confirmLabel={t('invoice.credit.create')}
        cancelLabel={t('common.cancel')}
        busy={creditNote.isPending}
        onCancel={() => setCreditOpen(false)}
        onConfirm={() => creditNote.mutate()}
      >
        <div className="flex flex-col gap-3">
          <TextField label="invoice.credit.reason" value={creditReason} onChange={(event) => setCreditReason(event.target.value)} />
          {detail.lines.map((line) => (
            <TextField
              key={line.id}
              label="invoice.credit.quantity"
              type="number"
              value={creditQuantities[line.id] ?? '0'}
              onChange={(event) => setCreditQuantities((current) => ({ ...current, [line.id]: event.target.value }))}
              hint={`${line.description} · ${line.quantity}`}
            />
          ))}
        </div>
      </ConfirmDialog>
    </div>
  )
}

const STATUS_TONE = {
  draft: 'neutral',
  issued: 'info',
  paid: 'success',
  part_paid: 'warning',
  void: 'danger',
  sent: 'info',
  accepted: 'success',
  rejected: 'danger',
  expired: 'warning',
} as const

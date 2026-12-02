import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button, buttonClass } from '../components/ui/Button'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Card } from '../components/ui/Card'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { DOCUMENT_STATUS_KEY } from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import {
  buildQuotationSnapshot,
  copyToClipboard,
  mailtoUrl,
  nextStatusActions,
  QUOTATION_STATUS_KEY,
  whatsappUrl,
} from '../lib/quotations'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { DocumentStatus } from '../types/database'

export function QuotationDetailPage() {
  const { id = '' } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const canEdit = hasPermission(role, 'documents.create')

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

  const snapshotQuery = useQuery({
    queryKey: ['quotation-snapshot', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document_snapshot', { p_document_id: id })
      if (error) throw error
      return data
    },
    enabled: canEdit,
  })

  const [busy, setBusy] = useState(false)

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['document', id] })
    void queryClient.invalidateQueries({ queryKey: ['quotations'] })
    void queryClient.invalidateQueries({ queryKey: ['quotation-snapshot', id] })
    void queryClient.invalidateQueries({ queryKey: ['invoices'] })
  }

  const statusMutation = useMutation({
    mutationFn: async (status: DocumentStatus) => {
      const { error } = await supabase.rpc('set_quotation_status', { p_id: id, p_status: status })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      showToast(t('quotation.action.statusUpdated'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const duplicate = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('duplicate_quotation', { p_id: id })
      if (error) throw error
      return data
    },
    onSuccess: (result) => {
      invalidate()
      showToast(t('quotation.action.duplicated', { number: result.number }), 'success')
      navigate(`/quotations/${result.id}`)
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const convert = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('convert_quotation_to_invoice', { p_id: id })
      if (error) throw error
      return data
    },
    onSuccess: (result) => {
      invalidate()
      showToast(t('quotation.action.converted', { number: result.number }), 'success')
      navigate(`/invoices/${result.id}`)
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const saveSnapshot = useMutation({
    mutationFn: async () => {
      const detail = documentQuery.data
      const config = settings.data
      if (!detail || !config) throw new Error('not ready')
      const { error } = await supabase.rpc('save_document_snapshot', {
        p_document_id: id,
        p_data: buildQuotationSnapshot(detail, config),
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      showToast(t('quotation.snapshot.saved'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  if (documentQuery.isLoading || settings.isLoading) {
    return <p className="text-sm text-[var(--faint)]">{t('common.loading')}</p>
  }
  const detail = documentQuery.data
  if (!detail) return <Alert tone="error">{t('quotation.notFound')}</Alert>

  const doc = detail.document
  const currency = settings.data?.currency ?? 'SAR'
  const shareUrl = `${window.location.origin}/quotations/${id}/print`
  const shareText = `${t('quotation.print.title')} ${doc.number} — ${formatMoney(doc.total, language, currency)}`
  const statusKey =
    QUOTATION_STATUS_KEY[doc.status as keyof typeof QUOTATION_STATUS_KEY] ??
    DOCUMENT_STATUS_KEY[doc.status]

  async function copyLink() {
    setBusy(true)
    const ok = await copyToClipboard(shareUrl)
    setBusy(false)
    showToast(t(ok ? 'quotation.share.linkCopied' : 'toast.actionFailed'), ok ? 'success' : 'error')
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/quotations" className="text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
            ← {t('quotation.back')}
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-[var(--ink)]">
            {t('quotation.detail.title', { number: doc.number })}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--muted)]">
            <Badge tone="info">{t(statusKey as TranslationKey)}</Badge>
            <span>{t('quotation.field.version')}: {doc.version}</span>
            <span>{t('quotation.field.validUntil')}: {doc.valid_until ? formatDate(doc.valid_until, language) : '—'}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to={`/quotations/${id}/print`} variant="secondary">
            {t('invoice.print')}
          </ButtonLink>
          {snapshotQuery.data ? (
            <ButtonLink to={`/quotations/${id}/print?snapshot=1`} variant="secondary">
              {t('quotation.snapshot.view')}
            </ButtonLink>
          ) : null}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Card>
          <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.detail.lines')}</h2>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.item')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.qty')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.price')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.discount')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.vat')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.amount')}</th>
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
          <dl className="mt-5 w-full max-w-sm space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.subtotal')}</dt><dd className="tabular-nums">{formatMoney(doc.subtotal, language, currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.discount')}</dt><dd className="tabular-nums">− {formatMoney(doc.discount, language, currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.vat')}</dt><dd className="tabular-nums">{formatMoney(doc.vat_amount, language, currency)}</dd></div>
            <div className="flex justify-between border-t border-[var(--line)] pt-2 text-base font-bold border-[var(--line-strong)]"><dt>{t('invoice.field.total')}</dt><dd className="tabular-nums">{formatMoney(doc.total, language, currency)}</dd></div>
          </dl>
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('common.status')}</h2>
            <div className="mt-4 flex flex-wrap gap-2">
              {canEdit
                ? nextStatusActions(doc.status).map((action) => (
                    <Button
                      key={action.status}
                      variant="secondary"
                      loading={statusMutation.isPending}
                      onClick={() => statusMutation.mutate(action.status)}
                    >
                      {t(action.key)}
                    </Button>
                  ))
                : null}
            </div>
            {canEdit ? (
              <div className="mt-5 flex flex-wrap gap-2 border-t border-[var(--line)] pt-5 border-[var(--line)]">
                <Button variant="secondary" loading={duplicate.isPending} onClick={() => duplicate.mutate()}>
                  {t('quotation.action.duplicate')}
                </Button>
                <Button variant="secondary" onClick={() => navigate(`/quotations/${id}/revise`)}>
                  {t('quotation.action.revise')}
                </Button>
                <Button loading={convert.isPending} onClick={() => convert.mutate()}>
                  {t('quotation.action.convert')}
                </Button>
                <Button variant="ghost" loading={saveSnapshot.isPending} onClick={() => saveSnapshot.mutate()}>
                  {t('quotation.snapshot.save')}
                </Button>
              </div>
            ) : null}
          </Card>

          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('quotation.share.title')}</h2>
            <p dir="ltr" className="mt-2 break-all rounded-lg bg-[var(--surface-2)] p-2 text-xs text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
              {shareUrl}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => void copyLink()}>
                {t('quotation.share.copyLink')}
              </Button>
              <a
                href={mailtoUrl(`${t('quotation.print.title')} ${doc.number}`, `${shareText}\n${shareUrl}`, detail.customer.email ?? '')}
                className={buttonClass('secondary')}
              >
                {t('quotation.share.email')}
              </a>
              <a
                href={whatsappUrl(`${shareText}\n${shareUrl}`)}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass('secondary')}
              >
                {t('quotation.share.whatsapp')}
              </a>
            </div>
          </Card>

          <Card>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{t('invoice.field.customer')}</h2>
            <p dir="auto" className="mt-2 font-medium">{detail.customer.name_ar || detail.customer.name}</p>
            {detail.customer.vat_number ? <p dir="ltr" className="text-xs">{detail.customer.vat_number}</p> : null}
            {detail.customer.address ? <p dir="auto" className="text-xs whitespace-pre-line">{detail.customer.address}</p> : null}
            {doc.notes ? <p dir="auto" className="mt-3 text-xs whitespace-pre-line">{doc.notes}</p> : null}
          </Card>
        </div>
      </div>
    </div>
  )
}

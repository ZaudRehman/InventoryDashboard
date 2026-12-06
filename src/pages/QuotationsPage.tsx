import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Button } from '../components/ui/Button'
import { DownloadPdfButton } from '../components/invoicing/DownloadPdfButton'
import { PageHeader } from '../components/layout/PageHeader'
import { Card } from '../components/ui/Card'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { formatMoney } from '../lib/inventory'
import { DOCUMENT_STATUS_KEY } from '../lib/invoicing'
import {
  buildQuotationWhatsAppText,
  copyToClipboard,
  QUOTATION_STATUS_KEY,
} from '../lib/quotations'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { DocumentStatus, DocumentSummary, Settings } from '../types/database'

const STATUS_TONE = {
  draft: 'neutral',
  sent: 'info',
  accepted: 'success',
  rejected: 'danger',
  expired: 'warning',
  superseded: 'neutral',
  converted: 'success',
} as const

type View = 'all' | 'followUp' | 'expiring' | 'acceptedNotInvoiced' | 'drafts'
const FILTER_STATUSES: DocumentStatus[] = [
  'draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded', 'converted',
]

export function QuotationsPage() {
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const navigate = useNavigate()
  const canCreate = hasPermission(role, 'documents.create')

  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<DocumentStatus | ''>('')
  const [customer, setCustomer] = useState('')
  const [salesman, setSalesman] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [view, setView] = useState<View>('all')
  const [showAllVersions, setShowAllVersions] = useState(false)
  const [page, setPage] = useState(0)

  const quotations = useQuery({
    queryKey: ['quotations', search, status, customer, salesman, from, to, view, showAllVersions, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_documents', {
        p_type: 'quotation',
        p_status: status || null,
        p_customer_id: customer || null,
        p_salesman_id: salesman || null,
        p_search: search,
        p_from: from || null,
        p_to: to || null,
        p_is_current: showAllVersions ? null : true,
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

  function daysLeft(item: DocumentSummary): number | null {
    if (!item.valid_until) return null
    return Math.ceil((new Date(`${item.valid_until}T23:59:59+03:00`).getTime() - Date.now()) / 86_400_000)
  }

  const visibleItems = (quotations.data?.items ?? []).filter((item) => {
    const left = daysLeft(item)
    if (view === 'followUp') return Boolean(item.follow_up_at) && new Date(item.follow_up_at!) <= new Date()
    if (view === 'expiring') return item.status === 'sent' && left !== null && left <= 7
    if (view === 'acceptedNotInvoiced') return item.status === 'accepted' && !item.converted_invoice_id
    if (view === 'drafts') return item.status === 'draft'
    return true
  })

  async function copyWhatsApp(item: DocumentSummary) {
    const { data, error } = await supabase.rpc('get_document', { p_id: item.id })
    if (error || !data) {
      showToast(t('toast.actionFailed'), 'error')
      return
    }
    const text = buildQuotationWhatsAppText(
      data,
      settings.data ?? ({ vat_rate: 15, currency: 'SAR' } as Settings),
      salesmen.data?.find((person) => person.id === data.document.salesman_id) ?? null,
    )
    const ok = await copyToClipboard(text)
    showToast(t(ok ? 'quotation.whatsappCopied' : 'toast.actionFailed'), ok ? 'success' : 'error')
  }

  const totalsByStatus = visibleItems.reduce<Record<string, { count: number; value: number }>>((acc, item) => {
    const current = acc[item.status] ?? { count: 0, value: 0 }
    acc[item.status] = { count: current.count + 1, value: current.value + Number(item.total) }
    return acc
  }, {})

  return (
    <div className="space-y-8">
      <PageHeader
        index="05"
        eyebrow="Documents"
        title={t('quotation.title')}
        subtitle={t('quotation.subtitle')}
        actions={canCreate ? <ButtonLink to="/quotations/new">{t('quotation.new')}</ButtonLink> : null}
      />

      {quotations.isError ? <Alert tone="error">{t('auth.error.generic')}</Alert> : null}

      <div className="flex flex-wrap gap-2 border-b border-[var(--line)]">
        {(['all', 'followUp', 'expiring', 'acceptedNotInvoiced', 'drafts'] as View[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => { setView(key); setPage(0) }}
            className={[
              'min-h-11 border-b-2 px-3 text-[12px] transition-colors',
              view === key
                ? 'border-[var(--ink)] font-medium text-[var(--ink)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]',
            ].join(' ')}
          >
            {t(`quotation.view.${key}` as TranslationKey)}
          </button>
        ))}
      </div>

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('quotation.list.search')}</span>
            <input
              type="search"
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(0) }}
              className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-[13px]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('common.status')}</span>
            <select value={status} onChange={(event) => { setStatus(event.target.value as DocumentStatus | ''); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              <option value="">{t('dashboard.filters.allStatuses')}</option>
              {FILTER_STATUSES.map((key) => <option key={key} value={key}>{t(DOCUMENT_STATUS_KEY[key] as TranslationKey)}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('invoice.list.customer')}</span>
            <select value={customer} onChange={(event) => { setCustomer(event.target.value); setPage(0) }} className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[13px]">
              <option value="">{t('invoice.list.customer')}</option>
              {customers.data?.map((entry) => <option key={entry.id} value={entry.id}>{entry.name_ar || entry.name}</option>)}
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
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-[12px]">
            <input type="checkbox" checked={showAllVersions} onChange={(event) => { setShowAllVersions(event.target.checked); setPage(0) }} />
            {t('quotation.versions.title')}
          </label>
          <Button variant="ghost" onClick={() => { setSearch(''); setStatus(''); setCustomer(''); setSalesman(''); setFrom(''); setTo(''); setPage(0) }}>
            {t('quotation.list.clear')}
          </Button>
        </div>
      </Card>

      <div className="flex flex-wrap gap-3">
        {Object.entries(totalsByStatus).map(([key, value]) => (
          <div key={key} className="panel min-w-36 px-4 py-3">
            <p className="eyebrow">{t(DOCUMENT_STATUS_KEY[key as DocumentStatus] as TranslationKey)}</p>
            <p className="num mt-2 text-[15px]">{value.count}</p>
            <p className="num mt-1 text-[11px] text-[var(--muted)]">{formatMoney(value.value, language, settings.data?.currency ?? 'SAR')}</p>
          </div>
        ))}
      </div>

      <Card className="overflow-hidden !p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[58rem] text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.number')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.date')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('quotation.field.validUntil')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.customer')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.status')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.total')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => {
                const left = daysLeft(item)
                return (
                  <tr key={item.id} className="border-t border-[var(--line)]">
                    <td className="px-3 py-3">
                      <Link to={`/quotations/${item.id}`} className="font-medium text-[var(--accent)] hover:underline">{item.number}</Link>
                      <span className="ms-2 text-xs text-[var(--faint)]">v{item.version}</span>
                    </td>
                    <td className="px-3 py-3">{formatDate(item.issue_date, language)}</td>
                    <td className="px-3 py-3">
                      {item.valid_until ? formatDate(item.valid_until, language) : '-'}
                      {left !== null && item.status === 'sent' ? (
                        <div className="mt-1"><Badge tone={left <= 2 ? 'warning' : 'neutral'}>{left <= 0 ? t('quotation.valid.expiresToday') : t('quotation.valid.daysLeft', { count: left })}</Badge></div>
                      ) : null}
                    </td>
                    <td dir="auto" className="px-3 py-3">{item.customer_name_ar || item.customer_name}</td>
                    <td className="px-3 py-3"><Badge tone={STATUS_TONE[item.status as keyof typeof STATUS_TONE] ?? 'neutral'}>{t(QUOTATION_STATUS_KEY[item.status as keyof typeof QUOTATION_STATUS_KEY] ?? DOCUMENT_STATUS_KEY[item.status] as TranslationKey)}</Badge></td>
                    <td className="px-3 py-3 tabular-nums">{formatMoney(item.total, language, settings.data?.currency ?? 'SAR')}</td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-2">
                        <ButtonLink to={`/quotations/${item.id}`} variant="secondary">{t('invoice.list.open')}</ButtonLink>
                        <Button variant="secondary" onClick={() => void copyWhatsApp(item)}>{t('whatsapp.copyText')}</Button>
                        <DownloadPdfButton documentId={item.id} title={t('invoice.list.download')} />
                        {canCreate && ['sent', 'rejected', 'expired'].includes(item.status) ? (
                          <Button variant="secondary" onClick={() => navigate(`/quotations/${item.id}/revise`)}>{t('quotation.action.revise')}</Button>
                        ) : null}
                        {canCreate && ['sent', 'accepted'].includes(item.status) && !item.converted_invoice_id ? (
                          <Button onClick={() => navigate(`/quotations/${item.id}`)}>{t('quotation.action.convert')}</Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })}
              {visibleItems.length === 0 ? (
                <tr><td colSpan={7} className="px-3 py-10 text-center text-[var(--faint)]">{quotations.isLoading ? t('common.loading') : t('quotation.list.empty')}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-4 py-3 text-xs">
          <span className="font-semibold">{t('invoice.list.totalAmount')}: {formatMoney(quotations.data?.totals?.amount ?? 0, language, settings.data?.currency ?? 'SAR')}</span>
          <div className="flex items-center gap-2">
            <Button variant="secondary" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>{t('dashboard.pagination.prev')}</Button>
            <span>{page + 1} / {Math.max(1, Math.ceil((quotations.data?.count ?? 0) / 50))}</span>
            <Button variant="secondary" disabled={page >= Math.ceil((quotations.data?.count ?? 0) / 50) - 1} onClick={() => setPage((current) => current + 1)}>{t('dashboard.pagination.next')}</Button>
          </div>
        </div>
      </Card>
    </div>
  )
}

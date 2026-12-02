import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { formatMoney } from '../lib/inventory'
import { DOCUMENT_STATUS_KEY } from '../lib/invoicing'
import { QUOTATION_STATUS_KEY } from '../lib/quotations'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { DocumentStatus } from '../types/database'

const STATUS_TONE = {
  draft: 'neutral',
  sent: 'info',
  accepted: 'success',
  rejected: 'danger',
  expired: 'warning',
} as const

const FILTER_STATUSES: DocumentStatus[] = ['draft', 'sent', 'accepted', 'rejected', 'expired']

export function QuotationsPage() {
  const { t, language } = useI18n()
  const { role } = useAuth()
  const canCreate = hasPermission(role, 'documents.create')

  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<DocumentStatus | ''>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(0)

  const quotations = useQuery({
    queryKey: ['quotations', search, status, from, to, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_documents', {
        p_type: 'quotation',
        p_status: status || null,
        p_search: search,
        p_from: from || null,
        p_to: to || null,
        p_limit: 50,
        p_offset: page * 50,
      })
      if (error) throw error
      return data
    },
    placeholderData: keepPreviousData,
  })

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--ink)]">{t('quotation.title')}</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('quotation.subtitle')}</p>
        </div>
        {canCreate ? (
          <ButtonLink to="/quotations/new">{t('quotation.new')}</ButtonLink>
        ) : null}
      </div>

      {quotations.isError ? <Alert tone="error">{t('auth.error.generic')}</Alert> : null}

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('quotation.list.search')}</span>
            <input
              type="search"
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(0) }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('common.status')}</span>
            <select
              value={status}
              onChange={(event) => { setStatus(event.target.value as DocumentStatus | ''); setPage(0) }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('dashboard.filters.allStatuses')}</option>
              {FILTER_STATUSES.map((key) => (
                <option key={key} value={key}>{t(DOCUMENT_STATUS_KEY[key] as TranslationKey)}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.from')}</span>
            <input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(0) }} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.to')}</span>
            <input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(0) }} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
        </div>
        <div className="mt-3">
          <Button variant="ghost" onClick={() => { setSearch(''); setStatus(''); setFrom(''); setTo(''); setPage(0) }}>
            {t('quotation.list.clear')}
          </Button>
        </div>
      </Card>

      <Card className="overflow-hidden !p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.number')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.date')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('quotation.field.validUntil')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.customer')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.status')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.total')}</th>
              </tr>
            </thead>
            <tbody>
              {quotations.data?.items.map((item) => (
                <tr key={item.id} className="border-t border-[var(--line)]">
                  <td className="px-3 py-3">
                    <Link to={`/quotations/${item.id}`} className="font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
                      {item.number}
                    </Link>
                    <span className="ms-2 text-xs text-[var(--faint)]">v{item.version}</span>
                  </td>
                  <td className="px-3 py-3">{formatDate(item.issue_date, language)}</td>
                  <td className="px-3 py-3">{item.valid_until ? formatDate(item.valid_until, language) : '—'}</td>
                  <td dir="auto" className="px-3 py-3">{item.customer_name_ar || item.customer_name}</td>
                  <td className="px-3 py-3"><Badge tone={STATUS_TONE[item.status as keyof typeof STATUS_TONE] ?? 'neutral'}>{t(QUOTATION_STATUS_KEY[item.status as keyof typeof QUOTATION_STATUS_KEY] ?? DOCUMENT_STATUS_KEY[item.status])}</Badge></td>
                  <td className="px-3 py-3 tabular-nums">{formatMoney(item.total, language, settings.data?.currency ?? 'SAR')}</td>
                </tr>
              ))}
              {(quotations.data?.items.length ?? 0) === 0 ? (
                <tr><td colSpan={6} className="px-3 py-10 text-center text-[var(--faint)]">
                  {quotations.isLoading ? t('common.loading') : t('quotation.list.empty')}
                </td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-4 py-3 text-xs border-[var(--line)]">
          <span className="font-semibold">{t('invoice.list.totalAmount')}: {formatMoney(quotations.data?.totals?.amount ?? 0, language, settings.data?.currency ?? 'SAR')}</span>
          <div className="flex items-center gap-2">
            <Button variant="secondary" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>{t('dashboard.pagination.prev')}</Button>
            <span>{page + 1} / {Math.max(1, Math.ceil((quotations.data?.count ?? 0) / 50))}</span>
            <Button variant="secondary" disabled={page >= Math.ceil((quotations.data?.count ?? 0) / 50) - 1} onClick={() => setPage((p) => p + 1)}>{t('dashboard.pagination.next')}</Button>
          </div>
        </div>
      </Card>
    </div>
  )
}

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
import { DELIVERY_STATUS_KEY, DOCUMENT_STATUS_KEY } from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { DocumentStatus } from '../types/database'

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

export function InvoicesPage() {
  const { t, language } = useI18n()
  const { role } = useAuth()
  const canCreate = hasPermission(role, 'documents.create')

  const [search, setSearch] = useState('')
  const [customer, setCustomer] = useState('')
  const [status, setStatus] = useState<DocumentStatus | ''>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [min, setMin] = useState('')
  const [max, setMax] = useState('')
  const [page, setPage] = useState(0)

  const documents = useQuery({
    queryKey: ['invoices', search, customer, status, from, to, min, max, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_documents', {
        p_type: 'invoice',
        p_status: status || null,
        p_customer_id: customer || null,
        p_search: search,
        p_from: from || null,
        p_to: to || null,
        p_min_amount: min === '' ? null : Number(min),
        p_max_amount: max === '' ? null : Number(max),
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

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  function clearFilters() {
    setSearch('')
    setCustomer('')
    setStatus('')
    setFrom('')
    setTo('')
    setMin('')
    setMax('')
    setPage(0)
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--ink)]">{t('invoice.title')}</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('invoice.subtitle')}</p>
        </div>
        {canCreate ? (
          <ButtonLink to="/invoices/new">{t('invoice.new')}</ButtonLink>
        ) : null}
      </div>

      {documents.isError ? <Alert tone="error">{t('auth.error.generic')}</Alert> : null}

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.search')}</span>
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.customer')}</span>
            <select
              value={customer}
              onChange={(event) => {
                setCustomer(event.target.value)
                setPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('invoice.list.customer')}</option>
              {customers.data?.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.name_ar || entry.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.status')}</span>
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as DocumentStatus | '')
                setPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('invoice.list.status')}</option>
              {(Object.keys(DOCUMENT_STATUS_KEY) as DocumentStatus[]).map((key) => (
                <option key={key} value={key}>{t(DOCUMENT_STATUS_KEY[key])}</option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <Button variant="ghost" onClick={clearFilters}>{t('invoice.list.clear')}</Button>
          </div>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.from')}</span>
            <input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(0) }} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.to')}</span>
            <input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(0) }} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.min')}</span>
            <input type="number" value={min} onChange={(event) => { setMin(event.target.value); setPage(0) }} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('invoice.list.max')}</span>
            <input type="number" value={max} onChange={(event) => { setMax(event.target.value); setPage(0) }} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
        </div>
      </Card>

      <Card className="overflow-hidden !p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[46rem] text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.number')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.date')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.customer')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.status')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.delivery.status')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.total')}</th>
              </tr>
            </thead>
            <tbody>
              {documents.data?.items.map((doc) => (
                <tr key={doc.id} className="border-t border-[var(--line)]">
                  <td className="px-3 py-3">
                    <Link to={`/invoices/${doc.id}`} className="font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
                      {doc.number}
                    </Link>
                  </td>
                  <td className="px-3 py-3">{formatDate(doc.issue_date, language)}</td>
                  <td dir="auto" className="px-3 py-3">{doc.customer_name_ar || doc.customer_name}</td>
                  <td className="px-3 py-3"><Badge tone={STATUS_TONE[doc.status]}>{t(DOCUMENT_STATUS_KEY[doc.status] as TranslationKey)}</Badge></td>
                  <td className="px-3 py-3">{t(DELIVERY_STATUS_KEY[doc.delivery_status])}</td>
                  <td className="px-3 py-3 tabular-nums">{formatMoney(doc.total, language, settings.data?.currency ?? 'SAR')}</td>
                </tr>
              ))}
              {(documents.data?.items.length ?? 0) === 0 ? (
                <tr><td colSpan={6} className="px-3 py-10 text-center text-[var(--faint)]">
                  {documents.isLoading ? t('common.loading') : t('invoice.list.empty')}
                </td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-4 py-3 text-xs border-[var(--line)]">
          <span className="font-semibold">
            {t('invoice.list.totalAmount')}: {formatMoney(documents.data?.totals?.amount ?? 0, language, settings.data?.currency ?? 'SAR')}
          </span>
          <Button variant="secondary" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>{t('dashboard.pagination.prev')}</Button>
          <span>{page + 1} / {Math.max(1, Math.ceil((documents.data?.count ?? 0) / 50))}</span>
          <Button variant="secondary" disabled={page >= Math.ceil((documents.data?.count ?? 0) / 50) - 1} onClick={() => setPage((p) => p + 1)}>{t('dashboard.pagination.next')}</Button>
        </div>
      </Card>
    </div>
  )
}

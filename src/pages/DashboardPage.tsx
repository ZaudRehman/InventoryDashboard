import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { useToast } from '../components/ui/ToastProvider'

import { useAuth } from '../hooks/useAuth'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import {
  downloadCsv,
  formatMoney,
  productStatus,
  toCsv,
} from '../lib/inventory'
import { supabase } from '../lib/supabase'
import { cn } from '../lib/utils'
import type { ProductStatus } from '../types/database'

const ImportDialog = lazy(() =>
  import('../components/inventory/ImportDialog').then((module) => ({
    default: module.ImportDialog,
  })),
)

type SortColumn = 'brand' | 'name' | 'quantity' | 'unit_price' | 'status'
type StatusFilter = ProductStatus | ''

const STATUS_TONE: Record<ProductStatus, 'danger' | 'warning' | 'success'> = {
  out: 'danger',
  low: 'warning',
  ok: 'success',
}

const STATUS_KEY: Record<ProductStatus, TranslationKey> = {
  out: 'dashboard.status.out',
  low: 'dashboard.status.low',
  ok: 'dashboard.status.ok',
}

function Tile({
  label,
  value,
  tone = 'neutral',
}: {
  label: TranslationKey
  value: string
  tone?: 'neutral' | 'danger' | 'warning'
}) {
  return (
    <div
      className={cn(
        'rounded-xl border p-4',
        tone === 'danger'
          ? 'border-[var(--bad)] bg-[var(--bad-soft)] border-[var(--bad)] bg-[var(--bad-soft)]'
          : tone === 'warning'
            ? 'border-[var(--warn)] bg-[var(--warn-soft)] border-[var(--warn)] bg-[var(--warn-soft)]'
            : 'border-[var(--line)] bg-[var(--surface)] border-[var(--line)] bg-[var(--surface)]',
      )}
    >
      <p className="text-xs font-semibold text-[var(--faint)]">
        <T>{label}</T>
      </p>
      <p className="mt-1 text-xl font-bold tabular-nums text-[var(--ink)]">{value}</p>
    </div>
  )
}

function T({ children }: { children: TranslationKey }) {
  const { t } = useI18n()
  return <>{t(children)}</>
}

export function DashboardPage() {
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const debouncedSearch = useDebouncedValue(search, 250)
  const [brand, setBrand] = useState('')
  const [status, setStatus] = useState<StatusFilter>('')
  const [sort, setSort] = useState<{ column: SortColumn; dir: 'asc' | 'desc' }>({
    column: 'name',
    dir: 'asc',
  })
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(50)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [thresholdDraft, setThresholdDraft] = useState('')

  const canEditSettings = hasPermission(role, 'settings.write')
  const canImport = hasPermission(role, 'products.write')

  const inventory = useQuery({
    queryKey: ['inventory', debouncedSearch, brand, status, sort.column, sort.dir, page, pageSize],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_search: debouncedSearch,
        p_brand: brand || null,
        p_status: status || null,
        p_sort: sort.column,
        p_dir: sort.dir,
        p_limit: pageSize,
        p_offset: page * pageSize,
      })
      if (error) throw error
      return data
    },
    placeholderData: keepPreviousData,
  })

  const brandsQuery = useQuery({
    queryKey: ['inventory-brands'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_brands')
      if (error) throw error
      return data
    },
  })

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  const negativeStockMutation = useMutation({
    mutationFn: async (value: boolean) => {
      const { error } = await supabase.rpc('admin_update_settings', {
        p_allow_negative_stock: value,
      })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
      showToast(t('dashboard.threshold.saved'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const thresholdMutation = useMutation({
    mutationFn: async (value: number) => {
      const { error } = await supabase.rpc('admin_update_settings', {
        p_low_stock_threshold: value,
      })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
      void queryClient.invalidateQueries({ queryKey: ['inventory'] })
      showToast(t('dashboard.threshold.saved'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const products = inventory.data?.items ?? []
  const totals = inventory.data?.totals
  const filtered = inventory.data?.filtered
  const threshold = inventory.data?.threshold ?? settingsQuery.data?.low_stock_threshold ?? 0
  const currency = settingsQuery.data?.currency ?? 'SAR'
  const totalPages = Math.max(1, Math.ceil((filtered?.count ?? 0) / pageSize))

  useEffect(() => {
    setThresholdDraft(String(threshold))
  }, [threshold])

  function resetPage() {
    setPage(0)
  }

  function changeSort(column: SortColumn) {
    setSort((current) =>
      current.column === column
        ? { column, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { column, dir: 'asc' },
    )
    resetPage()
  }

  function sortIndicator(column: SortColumn): string {
    if (sort.column !== column) return '↕'
    return sort.dir === 'asc' ? '↑' : '↓'
  }

  function header(column: SortColumn, label: TranslationKey): ReactNode {
    return (
      <th scope="col" aria-sort={sort.column === column ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className="px-3 py-2 text-start font-semibold">
        <button
          type="button"
          onClick={() => changeSort(column)}
          className="inline-flex items-center gap-1 rounded px-1 hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          {t(label)} <span aria-hidden="true">{sortIndicator(column)}</span>
        </button>
      </th>
    )
  }

  function clearFilters() {
    setSearch('')
    setBrand('')
    setStatus('')
    resetPage()
  }

  async function exportCsv() {
    try {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_search: debouncedSearch,
        p_brand: brand || null,
        p_status: status || null,
        p_sort: sort.column,
        p_dir: sort.dir,
        p_limit: 100000,
        p_offset: 0,
      })
      if (error || !data) throw error
      const rows: unknown[][] = [
        [
          t('dashboard.columns.brand'),
          t('dashboard.columns.product'),
          t('dashboard.details.sku'),
          t('dashboard.details.category'),
          t('dashboard.columns.quantity'),
          t('dashboard.columns.unitPrice'),
          t('dashboard.details.costPrice'),
          t('dashboard.details.reorder'),
          t('dashboard.columns.status'),
        ],
        ...data.items.map((product) => [
          product.brand,
          product.name,
          product.sku ?? '',
          product.category ?? '',
          product.quantity,
          product.unit_price ?? '',
          product.cost_price ?? '',
          product.reorder_level ?? '',
          t(STATUS_KEY[productStatus(product, data.threshold)]),
        ]),
      ]
      downloadCsv(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows))
    } catch {
      showToast(t('toast.actionFailed'), 'error')
    }
  }

  function saveThreshold() {
    const value = Number(thresholdDraft)
    if (!Number.isInteger(value) || value < 0) {
      showToast(t('toast.actionFailed'), 'error')
      return
    }
    thresholdMutation.mutate(value)
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--ink)]">
            {t('dashboard.title')}
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            {t('dashboard.subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => void exportCsv()}>
            {t('dashboard.export')}
          </Button>
          {canImport ? (
            <Button onClick={() => setImportOpen(true)}>{t('dashboard.import')}</Button>
          ) : null}
        </div>
      </div>

      {inventory.isError ? <Alert tone="error">{t('auth.error.generic')}</Alert> : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Tile label="dashboard.tiles.products" value={String(totals?.products ?? 0)} />
        <Tile label="dashboard.tiles.pieces" value={String(totals?.pieces ?? 0)} />
        <Tile label="dashboard.tiles.value" value={formatMoney(totals?.value ?? 0, language, currency)} />
        <Tile
          label="dashboard.tiles.out"
          value={String(totals?.out ?? 0)}
          tone={totals?.out ? 'danger' : 'neutral'}
        />
        <Tile
          label="dashboard.tiles.low"
          value={String(totals?.low ?? 0)}
          tone={totals?.low ? 'warning' : 'neutral'}
        />
        <Tile
          label="dashboard.tiles.noPrice"
          value={String(totals?.noPrice ?? 0)}
          tone={totals?.noPrice ? 'warning' : 'neutral'}
        />
      </div>

      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-60 flex-1 flex-col gap-1">
            <span className="text-xs font-medium text-[var(--muted)]">
              {t('dashboard.filters.search')}
            </span>
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                resetPage()
              }}
              placeholder={t('dashboard.filters.search')}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            />
          </label>

          <label className="flex min-w-40 flex-col gap-1">
            <span className="text-xs font-medium text-[var(--muted)]">
              {t('dashboard.columns.brand')}
            </span>
            <select
              value={brand}
              onChange={(event) => {
                setBrand(event.target.value)
                resetPage()
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('dashboard.filters.allBrands')}</option>
              {(brandsQuery.data ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>

          <label className="flex min-w-40 flex-col gap-1">
            <span className="text-xs font-medium text-[var(--muted)]">
              {t('dashboard.columns.status')}
            </span>
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as StatusFilter)
                resetPage()
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('dashboard.filters.allStatuses')}</option>
              <option value="out">{t('dashboard.status.out')}</option>
              <option value="low">{t('dashboard.status.low')}</option>
              <option value="ok">{t('dashboard.status.ok')}</option>
            </select>
          </label>

          <Button variant="ghost" onClick={clearFilters}>
            {t('dashboard.filters.clear')}
          </Button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {filtered ? (
            <span className="ms-auto text-xs text-[var(--faint)]">
              {t('dashboard.filteredLabel', {
                count: filtered.count,
                pieces: filtered.pieces,
                value: formatMoney(filtered.value, language, currency),
              })}
            </span>
          ) : null}
        </div>

        <div className="mt-5 flex flex-wrap items-end gap-3 border-t border-[var(--line)] pt-5 border-[var(--line)]">
          <div>
            <p className="text-sm font-semibold text-[var(--ink)]">
              {t('dashboard.threshold.title')}
            </p>
            <p className="text-xs text-[var(--faint)]">
              {t('dashboard.threshold.help')}
            </p>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-[var(--muted)]">
              {t('dashboard.threshold.label')}
            </span>
            <input
              type="number"
              min={0}
              step={1}
              value={canEditSettings ? thresholdDraft : String(threshold)}
              onChange={(event) => setThresholdDraft(event.target.value)}
              disabled={!canEditSettings || thresholdMutation.isPending}
              onBlur={() => {
                if (!canEditSettings && settingsQuery.data) {
                  setThresholdDraft(String(settingsQuery.data.low_stock_threshold))
                }
              }}
              className="min-h-10 w-28 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm disabled:bg-[var(--surface-2)] border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)] dark:disabled:bg-[var(--ink)]"
            />
          </label>
          {canEditSettings ? (
            <Button
              onClick={saveThreshold}
              loading={thresholdMutation.isPending}
              disabled={thresholdDraft === '' || Number(thresholdDraft) === threshold}
            >
              {t('dashboard.threshold.save')}
            </Button>
          ) : (
            <span className="text-xs text-[var(--faint)]">
              {t('dashboard.threshold.adminOnly')}
            </span>
          )}
          <label className="flex items-center gap-2 text-xs text-[var(--ink-2)]">
            <input
              type="checkbox"
              checked={settingsQuery.data?.allow_negative_stock ?? false}
              disabled={!canEditSettings || negativeStockMutation.isPending}
              onChange={(event) => negativeStockMutation.mutate(event.target.checked)}
            />
            {t('dashboard.allowNegative')}
          </label>
        </div>
      </Card>

      <Card className="overflow-hidden !p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[52rem] border-collapse text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
              <tr>
                {header('brand', 'dashboard.columns.brand')}
                {header('name', 'dashboard.columns.product')}
                {header('quantity', 'dashboard.columns.quantity')}
                {header('unit_price', 'dashboard.columns.unitPrice')}
                {header('status', 'dashboard.columns.status')}
                <th scope="col" className="px-3 py-2 text-start font-semibold">
                  {t('dashboard.columns.actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {inventory.isLoading ? (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center text-[var(--faint)]">
                    {t('dashboard.loading')}
                  </td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center text-[var(--faint)]">
                    {t('dashboard.noProducts')}
                  </td>
                </tr>
              ) : (
                products.map((product) => {
                  const state = productStatus(product, threshold)
                  const isExpanded = expanded === product.id
                  return (
                    <tr
                      key={product.id}
                      className="border-t border-[var(--line)] align-top border-[var(--line)]"
                    >
                      <td className="px-3 py-3 font-medium text-[var(--ink)]">
                        {product.brand}
                      </td>
                      <td className="px-3 py-3">
                        <Link
                          to={`/products/${product.id}`}
                          dir="auto"
                          className="font-medium text-[var(--accent)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] text-[var(--accent)]"
                        >
                          {product.name}
                        </Link>
                        {product.unit_price === null ? (
                          <Badge tone="danger">{t('dashboard.noPrice')}</Badge>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 tabular-nums">{product.quantity}</td>
                      <td className="px-3 py-3 tabular-nums">
                        {formatMoney(product.unit_price, language, currency)}
                      </td>
                      <td className="px-3 py-3">
                        <Badge tone={STATUS_TONE[state]}>{t(STATUS_KEY[state])}</Badge>
                      </td>
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => setExpanded(isExpanded ? null : product.id)}
                          className="rounded px-2 py-1 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] text-[var(--accent)] dark:hover:bg-[var(--accent-soft)]"
                        >
                          {isExpanded ? '−' : '+'}
                        </button>
                        {isExpanded ? (
                          <dl className="mt-2 grid w-56 gap-1 rounded-lg bg-[var(--page)] p-3 text-xs bg-[var(--surface-2)]">
                            <Detail label="dashboard.details.sku" value={product.sku} />
                            <Detail label="dashboard.details.category" value={product.category} />
                            <Detail
                              label="dashboard.details.costPrice"
                              value={formatMoney(product.cost_price, language, currency)}
                            />
                            <Detail
                              label="dashboard.details.reorder"
                              value={product.reorder_level === null ? '—' : String(product.reorder_level)}
                            />
                            <Detail
                              label="dashboard.details.carton"
                              value={product.pieces_per_carton === null ? '—' : String(product.pieces_per_carton)}
                            />
                          </dl>
                        ) : null}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] px-4 py-3 text-xs text-[var(--muted)] border-[var(--line)] text-[var(--muted)]">
          <span>
            {t('dashboard.pagination.summary', {
              from: (filtered?.count ?? 0) === 0 ? 0 : page * pageSize + 1,
              to: Math.min((page + 1) * pageSize, filtered?.count ?? 0),
              count: filtered?.count ?? 0,
            })}
          </span>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1">
              <select
                value={pageSize}
                onChange={(event) => {
                  setPageSize(Number(event.target.value))
                  resetPage()
                }}
                aria-label={t('dashboard.pagination.pageSize')}
                className="rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 py-1 border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
              >
                {[25, 50, 100].map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="secondary"
              onClick={() => setPage((current) => Math.max(0, current - 1))}
              disabled={page === 0}
            >
              {t('dashboard.pagination.prev')}
            </Button>
            <span className="tabular-nums">{page + 1} / {totalPages}</span>
            <Button
              variant="secondary"
              onClick={() => setPage((current) => Math.min(totalPages - 1, current + 1))}
              disabled={page >= totalPages - 1}
            >
              {t('dashboard.pagination.next')}
            </Button>
          </div>
        </div>
      </Card>

      {importOpen ? (
        <Suspense fallback={null}>
          <ImportDialog
            open={importOpen}
            onClose={() => setImportOpen(false)}
            onImported={() => {
              void queryClient.invalidateQueries({ queryKey: ['inventory'] })
              void queryClient.invalidateQueries({ queryKey: ['inventory-brands'] })
            }}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

function Detail({ label, value }: { label: TranslationKey; value: string | null }) {
  const { t } = useI18n()
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-[var(--faint)]">{t(label)}</dt>
      <dd dir="auto" className="font-medium text-[var(--ink-2)]">
        {value || '—'}
      </dd>
    </div>
  )
}

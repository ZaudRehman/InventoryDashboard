import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { LayoutGrid, List } from 'lucide-react'
import { ProductThumb } from '../components/products/ProductThumb'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { ButtonLink } from '../components/ui/ButtonLink'
import { PageHeader } from '../components/layout/PageHeader'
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
  onClick,
  className,
}: {
  label: TranslationKey
  value: string
  tone?: 'neutral' | 'danger' | 'warning'
  onClick?: () => void
  className?: string
}) {
  const body = (
    <>
      <p className="eyebrow"><T>{label}</T></p>
      <p className="num mt-4 text-[clamp(22px,2vw,26px)] leading-[1.05] tracking-[-0.05em] text-[var(--ink)] [overflow-wrap:anywhere]">{value}</p>
    </>
  )
  const style = cn(
    'w-full border-t-2 pt-4 text-start',
    className,
    onClick ? 'hover:opacity-70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]' : '',
    tone === 'danger'
      ? 'border-[var(--bad)]'
      : tone === 'warning'
        ? 'border-[var(--warn)]'
        : 'border-[var(--ink)]',
  )
  return onClick ? (
    <button type="button" onClick={onClick} className={style}>{body}</button>
  ) : (
    <div className={style}>{body}</div>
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
  const [importOpen, setImportOpen] = useState(false)
  const [thresholdDraft, setThresholdDraft] = useState('')
  const [view, setView] = useState<'table' | 'grid'>('table')
  const [noPhoto, setNoPhoto] = useState(false)

  const canEditSettings = hasPermission(role, 'settings.write')
  const canImport = hasPermission(role, 'products.write')

  const inventory = useQuery({
    queryKey: ['inventory', debouncedSearch, brand, status, noPhoto, sort.column, sort.dir, page, pageSize],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_search: debouncedSearch,
        p_brand: brand || null,
        p_status: status || null,
        p_sort: sort.column,
        p_dir: sort.dir,
        p_limit: pageSize,
        p_offset: page * pageSize,
        p_no_photo: noPhoto,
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

  function header(column: SortColumn, label: TranslationKey, className = ''): ReactNode {
    return (
      <th scope="col" aria-sort={sort.column === column ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('px-3 py-2 text-start font-semibold', className)}>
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
    setNoPhoto(false)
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
        p_no_photo: noPhoto,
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
    <div className="space-y-8">
      <PageHeader
        index="01"
        eyebrow="Overview"
        title={t('dashboard.title')}
        subtitle={t('dashboard.subtitle')}
        actions={
          <>
            <div className="flex rounded-sm border border-[var(--line)] p-0.5" role="group" aria-label={t('dashboard.view.table')}>
              <button
                type="button"
                onClick={() => setView('table')}
                aria-pressed={view === 'table'}
                className={cn(
                  'inline-flex min-h-8 items-center gap-1.5 rounded-sm px-2 text-[12px]',
                  view === 'table' ? 'bg-[var(--accent)] text-[var(--page)]' : 'text-[var(--muted)] hover:text-[var(--ink)]',
                )}
              >
                <List size={13} />
                {t('dashboard.view.table')}
              </button>
              <button
                type="button"
                onClick={() => setView('grid')}
                aria-pressed={view === 'grid'}
                className={cn(
                  'inline-flex min-h-8 items-center gap-1.5 rounded-sm px-2 text-[12px]',
                  view === 'grid' ? 'bg-[var(--accent)] text-[var(--page)]' : 'text-[var(--muted)] hover:text-[var(--ink)]',
                )}
              >
                <LayoutGrid size={13} />
                {t('dashboard.view.grid')}
              </button>
            </div>
            <Button variant="secondary" onClick={() => void exportCsv()}>
              {t('dashboard.export')}
            </Button>
            {canImport ? (
              <>
                <Button variant="secondary" onClick={() => setImportOpen(true)}>
                  {t('dashboard.import')}
                </Button>
                <ButtonLink to="/products/manage">{t('grid.nav')}</ButtonLink>
              </>
            ) : null}
          </>
        }
      />

      {inventory.isError ? <Alert tone="error">{t('auth.error.generic')}</Alert> : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8">
        <Tile label="dashboard.tiles.products" value={String(totals?.products ?? 0)} />
        <Tile label="dashboard.tiles.pieces" value={String(totals?.pieces ?? 0)} />
        <Tile
          label="dashboard.tiles.value"
          value={formatMoney(totals?.value ?? 0, language, currency)}
          className="xl:col-span-2"
        />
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
        <Tile
          label="dashboard.tile.noPhoto"
          value={String(totals?.noPhoto ?? 0)}
          tone={totals?.noPhoto ? 'warning' : 'neutral'}
          onClick={() => {
            setNoPhoto((current) => !current)
            resetPage()
          }}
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

          <label className="flex min-h-10 items-center gap-2 rounded-sm border border-[var(--line)] px-3 text-[12px]">
            <input
              type="checkbox"
              checked={noPhoto}
              onChange={(event) => {
                setNoPhoto(event.target.checked)
                resetPage()
              }}
            />
            <span>
              {t('dashboard.filters.noPhoto')} ({totals?.noPhoto ?? 0})
            </span>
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

      {view === 'table' ? (
      <Card className="overflow-hidden !p-0">
        <div className="max-h-[62vh] overflow-auto">
          <table className="w-full min-w-[86rem] border-collapse text-sm">
            <thead className="sticky top-0 z-20 bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)]">
              <tr>
                <th scope="col" className="sticky start-0 z-30 w-12 bg-[var(--surface-2)] px-3 py-2 text-start font-semibold">
                  {t('dashboard.columns.photo')}
                </th>
                {header('brand', 'dashboard.columns.brand', 'sticky start-[3rem] z-30 w-40 bg-[var(--surface-2)] whitespace-nowrap')}
                {header('name', 'dashboard.columns.product', 'sticky start-[13rem] z-30 w-56 bg-[var(--surface-2)] whitespace-nowrap')}
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">
                  {t('dashboard.details.sku')}
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">
                  {t('dashboard.details.category')}
                </th>
                {header('quantity', 'dashboard.columns.quantity', 'whitespace-nowrap')}
                {header('unit_price', 'dashboard.columns.unitPrice', 'whitespace-nowrap')}
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">
                  {t('dashboard.details.costPrice')}
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">
                  {t('dashboard.details.reorder')}
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">
                  {t('dashboard.details.carton')}
                </th>
                {header('status', 'dashboard.columns.status', 'whitespace-nowrap')}
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">
                  {t('dashboard.columns.actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {inventory.isLoading ? (
                <tr>
                  <td colSpan={12} className="px-3 py-10 text-center text-[var(--faint)]">
                    {t('dashboard.loading')}
                  </td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-3 py-10 text-center text-[var(--faint)]">
                    {t('dashboard.noProducts')}
                  </td>
                </tr>
              ) : (
                products.map((product) => {
                  const state = productStatus(product, threshold)
                  return (
                    <tr key={product.id} className="border-t border-[var(--line)] align-middle">
                      <td className="sticky start-0 z-10 w-12 bg-[var(--surface)] px-3 py-3">
                        <ProductThumb
                          path={product.photo_path}
                          name={product.name}
                          brand={product.brand}
                          size={40}
                        />
                      </td>
                      <td className="sticky start-[3rem] z-10 w-40 bg-[var(--surface)] px-3 py-3 font-medium text-[var(--ink)]">
                        {product.brand}
                      </td>
                      <td className="sticky start-[13rem] z-10 w-56 bg-[var(--surface)] px-3 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to={`/products/${product.id}`}
                            dir="auto"
                            className="font-medium text-[var(--accent)] hover:underline"
                          >
                            {product.name}
                          </Link>
                          {product.unit_price === null ? (
                            <Badge tone="danger">{t('dashboard.noPrice')}</Badge>
                          ) : null}
                        </div>
                      </td>
                      <td dir="ltr" className="whitespace-nowrap px-3 py-3 tabular-nums text-[12px]">
                        {product.sku || '-'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-[12px]">{product.category || '-'}</td>
                      <td className="whitespace-nowrap px-3 py-3 tabular-nums">{product.quantity}</td>
                      <td className="whitespace-nowrap px-3 py-3 tabular-nums">
                        {formatMoney(product.unit_price, language, currency)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 tabular-nums">
                        {formatMoney(product.cost_price, language, currency)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 tabular-nums">
                        {product.reorder_level ?? '-'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 tabular-nums">
                        {product.pieces_per_carton ?? '-'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <Badge tone={STATUS_TONE[state]}>{t(STATUS_KEY[state])}</Badge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <Link to={`/products/${product.id}`} className="text-[12px] text-[var(--accent)] hover:underline">
                          {t('invoice.list.open')}
                        </Link>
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
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {inventory.isLoading ? (
              <p className="col-span-full py-10 text-center text-[12px] text-[var(--faint)]">{t('dashboard.loading')}</p>
            ) : products.length === 0 ? (
              <p className="col-span-full py-10 text-center text-[12px] text-[var(--faint)]">{t('dashboard.noProducts')}</p>
            ) : (
              products.map((product) => {
                const state = productStatus(product, threshold)
                return (
                  <Link
                    key={product.id}
                    to={`/products/${product.id}`}
                    className="panel group flex flex-col overflow-hidden transition-colors hover:border-[var(--line-strong)]"
                  >
                    <div className="flex aspect-[4/3] w-full items-center justify-center border-b border-[var(--line)] bg-[var(--surface-2)] p-3">
                      <ProductThumb
                        path={product.photo_path}
                        name={product.name}
                        brand={product.brand}
                        fill
                      />
                    </div>
                    <div className="flex flex-1 flex-col p-4">
                      <div className="flex items-start justify-between gap-3">
                        <p className="eyebrow">{product.brand}</p>
                        <span dir="ltr" className="num text-[10px] text-[var(--faint)]">{product.sku || '-'}</span>
                      </div>
                      <p dir="auto" className="mt-2 line-clamp-2 min-h-[2.5rem] text-[13px] font-medium leading-snug">
                        {product.name}
                      </p>
                      <p className="mt-1 truncate text-[11px] text-[var(--faint)]">{product.category || '-'}</p>
                      {product.unit_price === null ? (
                        <div className="mt-3"><Badge tone="danger">{t('dashboard.noPrice')}</Badge></div>
                      ) : (
                        <p className="num mt-3 text-[15px] font-medium">{formatMoney(product.unit_price, language, currency)}</p>
                      )}
                      <div className="mt-auto flex items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
                        <Badge tone={STATUS_TONE[state]}>{t(STATUS_KEY[state])}</Badge>
                        <span className="num text-[11px] text-[var(--faint)]">{product.quantity} PCS</span>
                      </div>
                    </div>
                  </Link>
                )
              })
            )}
          </div>

          <div className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-[var(--muted)]">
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
                  className="rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 py-1 text-[var(--ink-2)]"
                >
                  {[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
                </select>
              </label>
              <Button variant="secondary" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>
                {t('dashboard.pagination.prev')}
              </Button>
              <span className="tabular-nums">{page + 1} / {totalPages}</span>
              <Button variant="secondary" disabled={page >= totalPages - 1} onClick={() => setPage((current) => Math.min(totalPages - 1, current + 1))}>
                {t('dashboard.pagination.next')}
              </Button>
            </div>
          </div>
        </>
      )}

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


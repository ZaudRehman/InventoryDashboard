import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { PageHeader } from '../components/layout/PageHeader'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { formatMoney, productStatus } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import type { ProductStatus } from '../types/database'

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

export function ProductsPage() {
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const canArchive = hasPermission(role, 'settings.write')

  const [search, setSearch] = useState('')
  const debounced = useDebouncedValue(search, 250)
  const [brand, setBrand] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  const [showArchived, setShowArchived] = useState(false)

  const products = useQuery({
    queryKey: ['product-list', debounced, brand, status, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_search: debounced,
        p_brand: brand || null,
        p_status: status || null,
        p_sort: 'name',
        p_dir: 'asc',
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

  const brands = useQuery({
    queryKey: ['inventory-brands'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_brands')
      if (error) throw error
      return data
    },
  })

  const archived = useQuery({
    queryKey: ['archived-products'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_archived_products')
      if (error) throw error
      return data
    },
    enabled: canArchive && showArchived,
  })

  const restore = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc('restore_product', { p_id: id })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['archived-products'] })
      void queryClient.invalidateQueries({ queryKey: ['product-list'] })
      void queryClient.invalidateQueries({ queryKey: ['inventory'] })
      void queryClient.invalidateQueries({ queryKey: ['inventory-brands'] })
      showToast(t('product.restoreSuccess'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const items = products.data?.items ?? []
  const totalPages = Math.max(1, Math.ceil((products.data?.filtered.count ?? 0) / 50))

  return (
    <div className="space-y-8">
      <PageHeader
        index="03"
        eyebrow="Catalogue"
        title={t('products.title')}
        subtitle={canArchive ? t('products.manageHint') : t('products.subtitle')}
        actions={canArchive ? <ButtonLink to="/products/manage">{t('grid.title')}</ButtonLink> : null}
      />

      {products.isError ? <Alert tone="error">{t('auth.error.generic')}</Alert> : null}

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
                setPage(0)
              }}
              placeholder={t('dashboard.filters.search')}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            />
          </label>
          <label className="flex min-w-40 flex-col gap-1">
            <span className="text-xs font-medium text-[var(--muted)]">
              {t('product.field.brand')}
            </span>
            <select
              value={brand}
              onChange={(event) => {
                setBrand(event.target.value)
                setPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('dashboard.filters.allBrands')}</option>
              {(brands.data ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-40 flex-col gap-1">
            <span className="text-xs font-medium text-[var(--muted)]">
              {t('common.status')}
            </span>
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value)
                setPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('dashboard.filters.allStatuses')}</option>
              <option value="out">{t('dashboard.status.out')}</option>
              <option value="low">{t('dashboard.status.low')}</option>
              <option value="ok">{t('dashboard.status.ok')}</option>
            </select>
          </label>
          {canArchive ? (
            <label className="flex items-center gap-2 text-sm text-[var(--ink-2)]">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(event) => setShowArchived(event.target.checked)}
              />
              {t('product.archived')}
            </label>
          ) : null}
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">{t('product.field.brand')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.field.name')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('dashboard.columns.quantity')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('dashboard.columns.unitPrice')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((product) => {
                const state = productStatus(product, products.data?.threshold ?? 0)
                return (
                  <tr key={product.id} className="border-t border-[var(--line)]">
                    <td className="px-3 py-3">{product.brand}</td>
                    <td className="px-3 py-3">
                      <Link
                        to={`/products/${product.id}`}
                        className="font-medium text-[var(--accent)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] text-[var(--accent)]"
                      >
                        {product.name}
                      </Link>
                    </td>
                    <td className="px-3 py-3 tabular-nums">{product.quantity}</td>
                    <td className="px-3 py-3 tabular-nums">
                      {formatMoney(product.unit_price, language, settings.data?.currency ?? 'SAR')}
                    </td>
                    <td className="px-3 py-3">
                      <Badge tone={STATUS_TONE[state]}>{t(STATUS_KEY[state])}</Badge>
                    </td>
                  </tr>
                )
              })}
              {items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center text-[var(--faint)]">
                    {products.isLoading
                      ? t('common.loading')
                      : canArchive
                        ? t('products.emptyHint')
                        : t('dashboard.noProducts')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
          <span>{t('dashboard.pagination.summary', {
            from: (products.data?.filtered.count ?? 0) === 0 ? 0 : page * 50 + 1,
            to: Math.min((page + 1) * 50, products.data?.filtered.count ?? 0),
            count: products.data?.filtered.count ?? 0,
          })}</span>
          <div className="flex items-center gap-2">
            <Button variant="secondary" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
              {t('dashboard.pagination.prev')}
            </Button>
            <span>{page + 1} / {totalPages}</span>
            <Button
              variant="secondary"
              disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              {t('dashboard.pagination.next')}
            </Button>
          </div>
        </div>
      </Card>

      {showArchived && canArchive ? (
        <Card>
          <h2 className="text-lg font-semibold text-[var(--ink)]">
            {t('product.archived')}
          </h2>
          {archived.isLoading ? (
            <p className="mt-3 text-sm text-[var(--faint)]">{t('common.loading')}</p>
          ) : (archived.data ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-[var(--faint)]">{t('dashboard.noProducts')}</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {archived.data?.map((product) => (
                <li key={product.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="text-sm text-[var(--ink-2)]">
                    {product.brand}: {product.name}
                  </span>
                  <Button
                    variant="secondary"
                    loading={restore.isPending}
                    onClick={() => restore.mutate(product.id)}
                  >
                    {t('product.restore')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </div>
  )
}

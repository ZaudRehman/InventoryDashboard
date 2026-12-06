import { useQuery } from '@tanstack/react-query'
import { useI18n } from '../../lib/i18n'
import { formatMoney } from '../../lib/inventory'
import { supabase } from '../../lib/supabase'
import type { Product } from '../../types/database'

export function ProductSelect({
  value,
  onSelect,
  disabled = false,
  error = null,
}: {
  value: string | null
  onSelect: (product: Product) => void
  disabled?: boolean
  error?: string | null
}) {
  const { t, language } = useI18n()

  const products = useQuery({
    queryKey: ['product-select-list'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_sort: 'brand',
        p_dir: 'asc',
        p_limit: 1000,
        p_offset: 0,
      })
      if (error) throw error
      return data.items
    },
    staleTime: 60_000,
  })

  return (
    <label className="flex flex-col gap-1.5">
      <span className="eyebrow">{t('invoice.line.chooseProduct')}</span>
      <select
        value={value ?? ''}
        disabled={disabled || products.isLoading}
        onChange={(event) => {
          const product = products.data?.find((item) => item.id === event.target.value)
          if (product) onSelect(product)
        }}
        className="min-h-11 w-full rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-[13px] text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/15 disabled:opacity-50"
      >
        <option value="">{products.isLoading ? t('common.loading') : t('invoice.line.chooseProduct')}</option>
        {(products.data ?? []).map((product) => (
          <option key={product.id} value={product.id}>
            {product.brand}: {product.name}
            {' · '}
            {product.unit_price === null
              ? t('dashboard.noPrice')
              : formatMoney(product.unit_price, language, 'SAR')}
            {' · '}
            {t('quotation.availability', { count: product.quantity })}
          </option>
        ))}
      </select>
      {error ? <span className="text-[12px] text-[var(--bad)]">{error}</span> : null}
      {products.isError ? (
        <span className="text-[11px] text-[var(--bad)]">{t('toast.actionFailed')}</span>
      ) : null}
    </label>
  )
}

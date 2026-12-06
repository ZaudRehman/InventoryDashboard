import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Modal } from '../ui/Modal'
import { ProductThumb } from '../products/ProductThumb'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useI18n } from '../../lib/i18n'
import { formatMoney } from '../../lib/inventory'
import { supabase } from '../../lib/supabase'
import type { Product } from '../../types/database'

export function ProductPickerModal({
  open,
  onClose,
  onSelect,
}: {
  open: boolean
  onClose: () => void
  onSelect: (product: Product) => void
}) {
  const { t, language } = useI18n()
  const [search, setSearch] = useState('')
  const [preview, setPreview] = useState<{ path: string; name: string; brand: string } | null>(null)
  const debounced = useDebouncedValue(search, 200)

  const products = useQuery({
    queryKey: ['product-picker', debounced],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_search: debounced,
        p_sort: 'name',
        p_dir: 'asc',
        p_limit: 50,
        p_offset: 0,
      })
      if (error) throw error
      return data.items
    },
    enabled: open,
  })

  return (
    <>
    <Modal open={open} title={t('invoice.line.product')} onClose={onClose} wide>
      <input
        type="search"
        autoFocus
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          const first = products.data?.[0]
          if (event.key === 'Enter' && first) {
            event.preventDefault()
            onSelect(first)
            setSearch('')
            onClose()
          }
        }}
        placeholder={t('doc.barcodeSearch')}
        className="min-h-11 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
      />
      <div className="mt-3 max-h-96 overflow-y-auto rounded-lg border border-[var(--line)] border-[var(--line-strong)]">
        {(products.data ?? []).map((product) => (
          <button
            key={product.id}
            type="button"
            onClick={() => {
              onSelect(product)
              setSearch('')
              onClose()
            }}
            className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-3 py-2 text-start text-sm last:border-0 hover:bg-[var(--accent-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] border-[var(--line)] dark:hover:bg-[var(--surface-2)]"
          >
            <span className="flex min-w-0 items-center gap-3">
              <span
                onMouseEnter={() => {
                  if (product.photo_path) setPreview({ path: product.photo_path, name: product.name, brand: product.brand })
                }}
                onClick={(event) => {
                  if (!product.photo_path) return
                  event.stopPropagation()
                  setPreview({ path: product.photo_path, name: product.name, brand: product.brand })
                }}
              >
                <ProductThumb path={product.photo_path} name={product.name} brand={product.brand} size={36} />
              </span>
              <span className="min-w-0">
                <span className="block truncate font-medium text-[var(--ink)]">{product.name}</span>
                <span className="block truncate text-xs text-[var(--faint)]">
                  {product.brand}
                  {product.sku ? ` · ${product.sku}` : ''}
                </span>
              </span>
            </span>
            <span className="text-xs tabular-nums text-[var(--muted)]">
              {t('quotation.availability', { count: product.quantity })} · {formatMoney(product.unit_price, language, 'SAR')}
            </span>
          </button>
        ))}
        {products.isLoading ? (
          <p className="p-4 text-center text-sm text-[var(--faint)]">{t('common.loading')}</p>
        ) : (products.data ?? []).length === 0 ? (
          <p className="p-4 text-center text-sm text-[var(--faint)]">{t('common.noResults')}</p>
        ) : null}
      </div>
    </Modal>
    {preview ? (
      <div
        className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--ink)]/80 p-6"
        onClick={() => setPreview(null)}
      >
        <img
          src={supabase.storage.from('product-photos').getPublicUrl(preview.path).data.publicUrl}
          alt={preview.name}
          onClick={(event) => event.stopPropagation()}
          className="max-h-[85vh] max-w-[85vw] rounded-sm object-contain"
        />
      </div>
    ) : null}
    </>
  )
}

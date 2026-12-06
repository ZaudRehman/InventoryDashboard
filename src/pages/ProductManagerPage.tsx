import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { PageHeader } from '../components/layout/PageHeader'
import { Modal } from '../components/ui/Modal'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { useI18n, type TranslationKey } from '../lib/i18n'
import {
  countProductsWithKey,
  guessGridMapping,
  gridRowsHaveErrors,
  isValidColumnKey,
  mergedPreview,
  parseGridText,
  rowsFromGrid,
  type GridMapping,
} from '../lib/grid'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import type { NewProductInput, Product, ProductColumn } from '../types/database'

const CORE_FIELDS: Array<{
  key: keyof NewProductInput
  label: TranslationKey
  type: 'text' | 'number'
}> = [
  { key: 'brand', label: 'product.field.brand', type: 'text' },
  { key: 'name', label: 'product.field.name', type: 'text' },
  { key: 'sku', label: 'product.field.sku', type: 'text' },
  { key: 'unit', label: 'product.field.unit', type: 'text' },
  { key: 'name_ar', label: 'product.field.name_ar', type: 'text' },
  { key: 'category', label: 'product.field.category', type: 'text' },
  { key: 'quantity', label: 'product.stocktake.counted', type: 'number' },
  { key: 'unit_price', label: 'product.field.unit_price', type: 'number' },
  { key: 'cost_price', label: 'product.field.cost_price', type: 'number' },
  { key: 'reorder_level', label: 'product.field.reorder_level', type: 'number' },
  { key: 'pieces_per_carton', label: 'product.field.pieces_per_carton', type: 'number' },
  { key: 'wattage', label: 'product.field.wattage', type: 'text' },
  { key: 'colour_temperature', label: 'product.field.colour_temperature', type: 'text' },
  { key: 'supplier', label: 'product.field.supplier', type: 'text' },
  { key: 'notes', label: 'product.field.notes', type: 'text' },
]

const PAGE_SIZE = 25

export function ProductManagerPage() {
  const { t, language } = useI18n()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [addOpen, setAddOpen] = useState(false)
  const [batchOpen, setBatchOpen] = useState(false)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [batchMapping, setBatchMapping] = useState<GridMapping>({})
  const [newColumn, setNewColumn] = useState({ key: '', label: '', type: 'text' })
  const [renames, setRenames] = useState<Record<string, string>>({})
  const [mergeState, setMergeState] = useState({
    sources: [] as string[],
    target: '',
    label: '',
    separator: ' ',
  })
  const [pendingDelete, setPendingDelete] = useState<ProductColumn | null>(null)
  const [confirmMerge, setConfirmMerge] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({})
  const [form, setForm] = useState<Record<string, string>>({
    brand: '',
    name: '',
    quantity: '0',
    unit: 'PCS',
  })

  const products = useQuery({
    queryKey: ['product-grid'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_sort: 'name',
        p_dir: 'asc',
        p_limit: 100000,
        p_offset: 0,
      })
      if (error) throw error
      return data.items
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

  const columns = settings.data?.product_columns ?? []
  const currency = settings.data?.currency ?? 'SAR'
  const allProducts = products.data ?? []
  const filtered = allProducts.filter((product) => {
    const term = search.trim().toLowerCase()
    return (
      !term ||
      product.brand.toLowerCase().includes(term) ||
      product.name.toLowerCase().includes(term) ||
      Object.values(product.custom_fields ?? {}).some((value) =>
        String(value ?? '').toLowerCase().includes(term),
      )
    )
  })
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const paged = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['product-grid'] })
    void queryClient.invalidateQueries({ queryKey: ['settings'] })
    void queryClient.invalidateQueries({ queryKey: ['inventory'] })
    void queryClient.invalidateQueries({ queryKey: ['product-list'] })
  }
  const fail = () => showToast(t('grid.failed'), 'error')
  const ok = (key: TranslationKey = 'grid.saved') => showToast(t(key), 'success')

  const addColumn = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('admin_add_product_column', {
        p_key: newColumn.key, p_label: newColumn.label, p_type: newColumn.type,
      })
      if (error) throw error
    },
    onSuccess: () => { invalidate(); setNewColumn({ key: '', label: '', type: 'text' }); ok() },
    onError: fail,
  })

  const renameColumn = useMutation({
    mutationFn: async ({ key, label }: { key: string; label: string }) => {
      const { error } = await supabase.rpc('admin_rename_product_column', { p_key: key, p_label: label })
      if (error) throw error
    },
    onSuccess: () => { invalidate(); ok() },
    onError: fail,
  })

  const deleteColumn = useMutation({
    mutationFn: async (key: string) => {
      const { error } = await supabase.rpc('admin_delete_product_column', { p_key: key })
      if (error) throw error
    },
    onSuccess: () => { invalidate(); setPendingDelete(null); ok() },
    onError: fail,
  })

  const mergeColumns = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('admin_merge_product_columns', {
        p_keys: mergeState.sources,
        p_target: mergeState.target,
        p_label: mergeState.label,
        p_separator: mergeState.separator,
        p_delete_sources: true,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setConfirmMerge(false)
      setMergeState({ sources: [], target: '', label: '', separator: ' ' })
      ok()
    },
    onError: fail,
  })

  const createProduct = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('admin_create_product_with_codes', {
        p_brand: form.brand ?? '',
        p_name: form.name ?? '',
        p_sku: form.sku || undefined,
        p_unit: form.unit || 'PCS',
        p_opening_quantity: Number(form.quantity || 0),
        p_unit_price: form.unit_price === '' ? undefined : Number(form.unit_price),
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setAddOpen(false)
      setForm({ brand: '', name: '', quantity: '0', unit: 'PCS' })
      ok()
    },
    onError: fail,
  })

  const pastedGrid = useMemo(() => parseGridText(pasteText), [pasteText])
  const pastedHeaders = pastedGrid[0] ?? []

  useEffect(() => {
    setBatchMapping(guessGridMapping(pastedHeaders, columns))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pastedHeaders.join('\t'), columns])

  const pastedRows = useMemo(
    () => (pastedGrid.length > 1 ? rowsFromGrid(pastedGrid, batchMapping, 1) : []),
    [pastedGrid, batchMapping],
  )

  const batchCreate = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('admin_batch_create_products', {
        p_items: pastedRows as NewProductInput[],
      })
      if (error) throw error
      if (data.errors.length > 0) throw new Error(data.errors[0]?.message)
    },
    onSuccess: () => {
      invalidate()
      setBatchOpen(false)
      setPasteText('')
      ok('grid.batchAdded')
    },
    onError: fail,
  })

  const updateRow = useMutation({
    mutationFn: async (changes: Array<{ id: string; key: string; value: string }>) => {
      for (const change of changes) {
        const { error } = await supabase.rpc('admin_update_custom_field', {
          p_product_id: change.id, p_key: change.key, p_value: change.value,
        })
        if (error) throw error
      }
    },
    onSuccess: () => { invalidate(); setEditingId(null); ok() },
    onError: fail,
  })

  const archive = useMutation({
    mutationFn: async (ids: string[]) => {
      const { error } = await supabase.rpc('admin_archive_products', { p_ids: ids })
      if (error) throw error
    },
    onSuccess: () => { invalidate(); setSelected(new Set()); setConfirmArchive(false); ok('grid.archived') },
    onError: fail,
  })

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function startEdit(product: Product) {
    const values: Record<string, string> = {}
    columns.forEach((column) => { values[column.key] = product.custom_fields?.[column.key] ?? '' })
    setDrafts((current) => ({ ...current, [product.id]: values }))
    setEditingId(product.id)
  }

  function saveRow(product: Product) {
    const values = drafts[product.id] ?? {}
    const changes = columns
      .filter((column) => (values[column.key] ?? '') !== (product.custom_fields?.[column.key] ?? ''))
      .map((column) => ({ id: product.id, key: column.key, value: values[column.key] ?? '' }))
    if (changes.length === 0) { setEditingId(null); return }
    updateRow.mutate(changes)
  }

  const mergeAffected = allProducts.filter((product) =>
    mergeState.sources.some((key) => String(product.custom_fields?.[key] ?? '').trim() !== ''),
  ).length
  const mergePreview = mergedPreview(allProducts, mergeState.sources, mergeState.separator)

  return (
    <div className="space-y-8">
      <PageHeader
        index="03.1"
        eyebrow="Catalogue"
        title={t('grid.title')}
        subtitle={t('grid.subtitle')}
        actions={
          <>
            <Link to="/products" className="text-[12px] text-[var(--muted)] hover:text-[var(--ink)]">
              ← {t('grid.back')}
            </Link>
            <Button variant="secondary" onClick={() => setColumnsOpen(true)}>{t('grid.columns.title')}</Button>
            <Button variant="secondary" onClick={() => setBatchOpen(true)}>{t('grid.batchAdd')}</Button>
            <Button onClick={() => setAddOpen(true)}>{t('grid.addProduct')}</Button>
          </>
        }
      />

      {products.isError || settings.isError ? <Alert tone="error">{t('grid.failed')}</Alert> : null}

      <Card className="overflow-hidden !p-0">
        <div className="flex flex-wrap items-center gap-3 border-b border-[var(--line)] p-4">
          <input
            type="search"
            value={search}
            onChange={(event) => { setSearch(event.target.value); setPage(0) }}
            placeholder={t('dashboard.filters.search')}
            className="min-h-10 min-w-64 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm"
          />
          <span className="text-xs text-[var(--muted)]">{t('grid.selected', { count: selected.size })}</span>
          <Button
            variant="secondary"
            disabled={selected.size === 0}
            onClick={() => setConfirmArchive(true)}
          >
            {t('grid.archiveSelected')}
          </Button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)]">
              <tr>
                <th scope="col" className="px-3 py-2" />
                <th scope="col" className="px-3 py-2 text-start">{t('product.field.brand')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.field.name')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('dashboard.columns.quantity')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('dashboard.columns.unitPrice')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.field.unit')}</th>
                {columns.map((column) => (
                  <th key={column.key} scope="col" className="px-3 py-2 text-start">{column.label}</th>
                ))}
                <th scope="col" className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {paged.map((product) => {
                const editing = editingId === product.id
                return (
                  <tr key={product.id} className="border-t border-[var(--line)]">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selected.has(product.id)}
                        onChange={() => toggle(product.id)}
                        aria-label={`${product.brand} ${product.name}`}
                      />
                    </td>
                    <td className="px-3 py-2">{product.brand}</td>
                    <td className="px-3 py-2">
                      <Link to={`/products/${product.id}`} className="text-[var(--accent)] hover:underline">
                        {product.name}
                      </Link>
                    </td>
                    <td className="px-3 py-2 tabular-nums">{product.quantity}</td>
                    <td className="px-3 py-2 tabular-nums">{formatMoney(product.unit_price, language, currency)}</td>
                    <td className="px-3 py-2">{product.unit}</td>
                    {columns.map((column) => (
                      <td key={column.key} className="px-3 py-2">
                        {editing ? (
                          <input
                            type={column.type === 'number' ? 'number' : 'text'}
                            value={drafts[product.id]?.[column.key] ?? ''}
                            onChange={(event) => setDrafts((current) => ({
                              ...current,
                              [product.id]: { ...(current[product.id] ?? {}), [column.key]: event.target.value },
                            }))}
                            className="w-28 rounded border border-[var(--line-strong)] bg-[var(--surface)] px-2 py-1 text-sm"
                          />
                        ) : (
                          product.custom_fields?.[column.key] || '-'
                        )}
                      </td>
                    ))}
                    <td className="px-3 py-2 text-end whitespace-nowrap">
                      {editing ? (
                        <div className="flex justify-end gap-2">
                          <Button variant="secondary" onClick={() => setEditingId(null)}>{t('grid.cancelRow')}</Button>
                          <Button loading={updateRow.isPending} onClick={() => saveRow(product)}>{t('grid.saveRow')}</Button>
                        </div>
                      ) : (
                        <Button variant="ghost" disabled={columns.length === 0} onClick={() => startEdit(product)}>
                          {t('grid.edit')}
                        </Button>
                      )}
                    </td>
                  </tr>
                )
              })}
              {paged.length === 0 ? (
                <tr>
                  <td colSpan={7 + columns.length} className="px-3 py-8 text-center text-[var(--muted)]">
                    {products.isLoading ? t('common.loading') : t('grid.empty')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] p-4 text-xs">
          <span>{t('grid.page', { page: page + 1, pages })}</span>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
              {t('dashboard.pagination.prev')}
            </Button>
            <Button variant="secondary" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
              {t('dashboard.pagination.next')}
            </Button>
          </div>
        </div>
      </Card>

      <Modal open={addOpen} title={t('grid.addProduct')} onClose={() => setAddOpen(false)} wide>
        <div className="grid gap-3 sm:grid-cols-2">
          {CORE_FIELDS.map((field) => (
            <TextField
              key={String(field.key)}
              label={field.label}
              type={field.type}
              value={form[String(field.key)] ?? ''}
              onChange={(event) => setForm((current) => ({ ...current, [String(field.key)]: event.target.value }))}
            />
          ))}
          {columns.map((column) => (
            <TextField
              key={column.key}
              label="grid.cellHint"
              labelText={column.label}
              value={form[`custom_${column.key}`] ?? ''}
              onChange={(event) => setForm((current) => ({ ...current, [`custom_${column.key}`]: event.target.value }))}
            />
          ))}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setAddOpen(false)}>{t('common.cancel')}</Button>
          <Button loading={createProduct.isPending} disabled={!form.brand?.trim() || !form.name?.trim()} onClick={() => createProduct.mutate()}>
            {t('grid.addProduct')}
          </Button>
        </div>
      </Modal>

      <Modal open={batchOpen} title={t('grid.batchTitle')} onClose={() => setBatchOpen(false)} wide>
        <p className="text-sm text-[var(--muted)]">{t('grid.pasteHelp')}</p>
        <textarea
          value={pasteText}
          onChange={(event) => setPasteText(event.target.value)}
          rows={8}
          className="mt-3 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] p-3 font-mono text-xs"
        />
        {pastedHeaders.length > 0 ? (
          <>
            <h3 className="mt-4 text-sm font-semibold">{t('grid.pasteMapping')}</h3>
            <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[...CORE_FIELDS.map((field) => ({ key: String(field.key), label: t(field.label) })),
                ...columns.map((column) => ({ key: column.key, label: column.label }))].map((field) => (
                <label key={field.key} className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-[var(--muted)]">{field.label}</span>
                  <select
                    value={batchMapping[field.key] ?? ''}
                    onChange={(event) => setBatchMapping((current) => ({
                      ...current,
                      [field.key]: event.target.value === '' ? null : Number(event.target.value),
                    }))}
                    className="min-h-9 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm"
                  >
                    <option value="">-</option>
                    {pastedHeaders.map((header, index) => (
                      <option key={`${header}-${index}`} value={index}>{header || `#${index + 1}`}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <p className="mt-3 text-xs text-[var(--muted)]">{t('grid.batchPreview', { count: pastedRows.length })}</p>
            {gridRowsHaveErrors(pastedRows) ? (
              <p className="mt-2 text-xs text-[var(--bad)]">{t('invoice.editor.validation')}</p>
            ) : null}
          </>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setBatchOpen(false)}>{t('common.cancel')}</Button>
          <Button
            loading={batchCreate.isPending}
            disabled={pastedRows.length === 0 || gridRowsHaveErrors(pastedRows)}
            onClick={() => batchCreate.mutate()}
          >
            {t('grid.batchImport', { count: pastedRows.length })}
          </Button>
        </div>
      </Modal>

      <Modal open={columnsOpen} title={t('grid.columns.title')} onClose={() => setColumnsOpen(false)} wide>
        <div className="flex flex-wrap items-end gap-3">
          <TextField label="grid.columnKey" value={newColumn.key} onChange={(e) => setNewColumn((v) => ({ ...v, key: e.target.value }))} />
          <TextField label="grid.columnLabel" value={newColumn.label} onChange={(e) => setNewColumn((v) => ({ ...v, label: e.target.value }))} />
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('grid.columnType')}</span>
            <select
              value={newColumn.type}
              onChange={(e) => setNewColumn((v) => ({ ...v, type: e.target.value }))}
              className="min-h-11 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm"
            >
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="date">Date</option>
            </select>
          </label>
          <Button
            loading={addColumn.isPending}
            disabled={!isValidColumnKey(newColumn.key.trim()) || !newColumn.label.trim()}
            onClick={() => addColumn.mutate()}
          >
            {t('grid.columnAdd')}
          </Button>
        </div>
        {newColumn.key.trim() !== '' && !isValidColumnKey(newColumn.key.trim()) ? (
          <p className="mt-2 text-xs text-[var(--bad)]">{t('grid.invalidKey')}</p>
        ) : null}

        <ul className="mt-5 divide-y divide-[var(--line)]">
          {columns.map((column) => (
            <li key={column.key} className="flex flex-wrap items-center gap-2 py-2">
              <code className="text-xs text-[var(--muted)]">{column.key}</code>
              <input
                value={renames[column.key] ?? column.label}
                onChange={(e) => setRenames((v) => ({ ...v, [column.key]: e.target.value }))}
                aria-label={`${t('grid.columnRename')} ${column.key}`}
                className="min-h-9 rounded border border-[var(--line)] bg-[var(--surface)] px-2 text-sm"
              />
              <Button variant="secondary" onClick={() => renameColumn.mutate({ key: column.key, label: renames[column.key] ?? column.label })}>
                {t('grid.columnRename')}
              </Button>
              <Button variant="danger" onClick={() => setPendingDelete(column)}>{t('grid.columnDelete')}</Button>
            </li>
          ))}
        </ul>

        <div className="mt-6 border-t border-[var(--line)] pt-5">
          <h3 className="text-sm font-semibold">{t('grid.merge.title')}</h3>
          <div className="mt-3 flex flex-wrap gap-3">
            {columns.map((column) => (
              <label key={column.key} className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={mergeState.sources.includes(column.key)}
                  onChange={(e) => setMergeState((v) => ({
                    ...v,
                    sources: e.target.checked
                      ? [...v.sources, column.key]
                      : v.sources.filter((key) => key !== column.key),
                  }))}
                />
                {column.label}
              </label>
            ))}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <TextField label="grid.merge.target" value={mergeState.target} onChange={(e) => setMergeState((v) => ({ ...v, target: e.target.value }))} />
            <TextField label="grid.merge.label" value={mergeState.label} onChange={(e) => setMergeState((v) => ({ ...v, label: e.target.value }))} />
            <TextField label="grid.merge.separator" value={mergeState.separator} onChange={(e) => setMergeState((v) => ({ ...v, separator: e.target.value }))} />
          </div>
          {mergeState.sources.length > 0 ? (
            <div className="mt-4">
              <p className="text-xs font-semibold">{t('grid.affected', { count: mergeAffected })}</p>
              <p className="mt-1 text-xs text-[var(--muted)]">{t('grid.mergePreview')}</p>
              <ul className="mt-1 space-y-1 text-xs">
                {mergePreview.map((preview, index) => (
                  <li key={index}>{t('grid.mergeValue', { name: preview.name, value: preview.result })}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <Button
            className="mt-4"
            disabled={mergeState.sources.length === 0 || !isValidColumnKey(mergeState.target.trim()) || !mergeState.label.trim()}
            onClick={() => setConfirmMerge(true)}
          >
            {t('grid.merge.run')}
          </Button>
        </div>
      </Modal>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t('grid.columnDelete')}
        confirmLabel={t('grid.columnDelete')}
        cancelLabel={t('common.cancel')}
        danger
        busy={deleteColumn.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => { if (pendingDelete) deleteColumn.mutate(pendingDelete.key) }}
      >
        {pendingDelete
          ? t('grid.deleteColumnConfirm', {
              label: pendingDelete.label,
              count: countProductsWithKey(allProducts, pendingDelete.key),
            })
          : ''}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmMerge}
        title={t('grid.merge.title')}
        confirmLabel={t('grid.merge.run')}
        cancelLabel={t('common.cancel')}
        busy={mergeColumns.isPending}
        onCancel={() => setConfirmMerge(false)}
        onConfirm={() => mergeColumns.mutate()}
      >
        {t('grid.mergeConfirm', { count: mergeState.sources.length, label: mergeState.label })}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmArchive}
        title={t('grid.archiveSelected')}
        confirmLabel={t('grid.archiveSelected')}
        cancelLabel={t('common.cancel')}
        danger
        busy={archive.isPending}
        onCancel={() => setConfirmArchive(false)}
        onConfirm={() => archive.mutate([...selected])}
      >
        {t('grid.affected', { count: selected.size })}
      </ConfirmDialog>
    </div>
  )
}

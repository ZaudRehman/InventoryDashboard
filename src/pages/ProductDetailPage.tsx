import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { authErrorKey } from '../lib/auth/errors'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { formatMoney, productStatus } from '../lib/inventory'
import {
  DIRECTION_TYPES,
  MOVEMENT_TYPE_KEY,
  parseMovementAmount,
  signedChange,
  type MovementDirection,
} from '../lib/product'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { Product, StockMovement } from '../types/database'

interface FormValues {
  sku: string
  brand: string
  name: string
  name_ar: string
  category: string
  unit_price: string
  cost_price: string
  reorder_level: string
  pieces_per_carton: string
  wattage: string
  colour_temperature: string
  supplier: string
  notes: string
}

const EMPTY: FormValues = {
  sku: '',
  brand: '',
  name: '',
  name_ar: '',
  category: '',
  unit_price: '',
  cost_price: '',
  reorder_level: '',
  pieces_per_carton: '',
  wattage: '',
  colour_temperature: '',
  supplier: '',
  notes: '',
}

function toForm(product: Product | null | undefined): FormValues {
  return {
    sku: product?.sku ?? '',
    brand: product?.brand ?? '',
    name: product?.name ?? '',
    name_ar: product?.name_ar ?? '',
    category: product?.category ?? '',
    unit_price: product?.unit_price === null || product?.unit_price === undefined ? '' : String(product.unit_price),
    cost_price: product?.cost_price === null || product?.cost_price === undefined ? '' : String(product.cost_price),
    reorder_level: product?.reorder_level === null || product?.reorder_level === undefined ? '' : String(product.reorder_level),
    pieces_per_carton: product?.pieces_per_carton === null || product?.pieces_per_carton === undefined ? '' : String(product.pieces_per_carton),
    wattage: product?.wattage ?? '',
    colour_temperature: product?.colour_temperature ?? '',
    supplier: product?.supplier ?? '',
    notes: product?.notes ?? '',
  }
}

function optional(value: string): string | undefined {
  return value.trim() === '' ? undefined : value.trim()
}

function optionalNumber(value: string): number | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function ProductDetailPage() {
  const { id = '' } = useParams<{ id: string }>()
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const canEdit = hasPermission(role, 'products.write')
  const canEditPrices = hasPermission(role, 'prices.write')
  const canArchive = hasPermission(role, 'settings.write')

  const [values, setValues] = useState<FormValues>(EMPTY)
  const [formError, setFormError] = useState<TranslationKey | null>(null)
  const [direction, setDirection] = useState<MovementDirection>('in')
  const [moveType, setMoveType] = useState<StockMovement['type']>('purchase')
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [moveNote, setMoveNote] = useState('')
  const [allowNegative, setAllowNegative] = useState(false)
  const [counted, setCounted] = useState('')
  const [countNote, setCountNote] = useState('')
  const [historyType, setHistoryType] = useState('')
  const [historyFrom, setHistoryFrom] = useState('')
  const [historyTo, setHistoryTo] = useState('')
  const [historyPage, setHistoryPage] = useState(0)
  const [confirmArchive, setConfirmArchive] = useState(false)

  const productQuery = useQuery({
    queryKey: ['product', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('products').select('*').eq('id', id).maybeSingle()
      if (error) throw error
      return data
    },
  })

  const product = productQuery.data

  useEffect(() => {
    setValues(toForm(product))
    if (product) setCounted(String(product.quantity))
  }, [product])

  useEffect(() => {
    setMoveType(DIRECTION_TYPES[direction][0] ?? 'purchase')
  }, [direction])

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  const movements = useQuery({
    queryKey: ['product-movements', id, historyType, historyFrom, historyTo, historyPage],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_product_movements', {
        p_product_id: id,
        p_type: historyType || null,
        p_from: historyFrom ? new Date(historyFrom).toISOString() : null,
        p_to: historyTo ? new Date(`${historyTo}T23:59:59`).toISOString() : null,
        p_limit: 25,
        p_offset: historyPage * 25,
      })
      if (error) throw error
      return data
    },
  })

  const priceHistory = useQuery({
    queryKey: ['product-price-history', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_product_price_history', { p_product_id: id })
      if (error) throw error
      return data
    },
  })

  function invalidateAll() {
    void queryClient.invalidateQueries({ queryKey: ['product', id] })
    void queryClient.invalidateQueries({ queryKey: ['product-movements', id] })
    void queryClient.invalidateQueries({ queryKey: ['product-price-history', id] })
    void queryClient.invalidateQueries({ queryKey: ['inventory'] })
    void queryClient.invalidateQueries({ queryKey: ['product-list'] })
    void queryClient.invalidateQueries({ queryKey: ['archived-products'] })
    void queryClient.invalidateQueries({ queryKey: ['inventory-brands'] })
  }

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('update_product', {
        p_id: id,
        p_sku: optional(values.sku),
        p_brand: values.brand,
        p_name: values.name,
        p_name_ar: optional(values.name_ar),
        p_category: optional(values.category),
        p_unit_price: canEditPrices ? optionalNumber(values.unit_price) : undefined,
        p_cost_price: canEditPrices ? optionalNumber(values.cost_price) : undefined,
        p_reorder_level: optionalNumber(values.reorder_level),
        p_pieces_per_carton: optionalNumber(values.pieces_per_carton),
        p_wattage: optional(values.wattage),
        p_colour_temperature: optional(values.colour_temperature),
        p_supplier: optional(values.supplier),
        p_notes: values.notes,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidateAll()
      showToast(t('product.saved'), 'success')
    },
    onError: () => showToast(t('product.saveFailed'), 'error'),
  })

  const move = useMutation({
    mutationFn: async () => {
      const parsed = parseMovementAmount(direction, amount)
      if (parsed === null) throw new Error('invalid amount')
      const { error } = await supabase.rpc('record_stock_movement', {
        p_product_id: id,
        p_change: signedChange(direction, parsed),
        p_type: moveType,
        p_reference: optional(reference),
        p_note: optional(moveNote),
        p_allow_negative: allowNegative,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidateAll()
      setAmount('')
      setReference('')
      setMoveNote('')
      setAllowNegative(false)
      showToast(t('product.movement.success'), 'success')
    },
    onError: (error) => {
      const key = authErrorKey(error)
      showToast(
        key === 'auth.error.permission' || key === 'auth.error.generic'
          ? t('product.movement.insufficient')
          : t(key),
        'error',
      )
    },
  })

  const stocktake = useMutation({
    mutationFn: async () => {
      const value = Number(counted)
      if (!Number.isInteger(value) || value < 0) throw new Error('invalid count')
      const { error } = await supabase.rpc('stocktake_product', {
        p_product_id: id,
        p_counted: value,
        p_note: optional(countNote),
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidateAll()
      setCountNote('')
      showToast(t('product.stocktake.success'), 'success')
    },
    onError: () => showToast(t('product.movement.insufficient'), 'error'),
  })

  const archive = useMutation({
    mutationFn: async () => {
      const rpc = product?.archived_at ? 'restore_product' : 'archive_product'
      const { error } = await supabase.rpc(rpc, { p_id: id })
      if (error) throw error
    },
    onSuccess: () => {
      invalidateAll()
      setConfirmArchive(false)
      showToast(t(product?.archived_at ? 'product.restoreSuccess' : 'product.archiveSuccess'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  const photo = useMutation({
    mutationFn: async (file: File) => {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        setFormError('product.photo.invalidType')
        return
      }
      if (file.size > 5 * 1024 * 1024) {
        setFormError('product.photo.tooLarge')
        return
      }
      const extension = file.type.split('/')[1] ?? 'jpg'
      const path = `${id}/${crypto.randomUUID()}.${extension}`
      const { error: uploadError } = await supabase.storage
        .from('product-photos')
        .upload(path, file, { upsert: true, contentType: file.type })
      if (uploadError) throw uploadError
      const { error: updateError } = await supabase.rpc('update_product', {
        p_id: id,
        p_photo_path: path,
      })
      if (updateError) throw updateError
    },
    onSuccess: () => {
      invalidateAll()
      showToast(t('product.saved'), 'success')
    },
    onError: () => showToast(t('product.photo.uploadFailed'), 'error'),
  })

  const removePhoto = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('update_product', { p_id: id, p_photo_path: '' })
      if (error) throw error
    },
    onSuccess: () => {
      invalidateAll()
      showToast(t('product.saved'), 'success')
    },
    onError: () => showToast(t('toast.actionFailed'), 'error'),
  })

  function field(key: keyof FormValues, label: TranslationKey, type = 'text') {
    return (
      <TextField
        label={label}
        type={type}
        value={values[key]}
        disabled={!canEdit || save.isPending}
        onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
      />
    )
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)
    if (!values.brand.trim() || !values.name.trim()) {
      setFormError('product.saveFailed')
      return
    }
    save.mutate()
  }

  if (productQuery.isLoading) {
    return <p className="text-sm text-[var(--faint)]">{t('common.loading')}</p>
  }

  if (!product) {
    return (
      <Alert tone="error">
        {t('product.saveFailed')} · <Link to="/products">{t('product.back')}</Link>
      </Alert>
    )
  }

  const status = productStatus(product, settingsQuery.data?.low_stock_threshold ?? 0)
  const imageUrl = product.photo_path
    ? supabase.storage.from('product-photos').getPublicUrl(product.photo_path).data.publicUrl
    : null
  const historyTotal = movements.data?.count ?? 0
  const historyPages = Math.max(1, Math.ceil(historyTotal / 25))

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/products" className="text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
            ← {t('product.back')}
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-[var(--ink)]">
            {product.brand} — {product.name}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--muted)]">
            <Badge tone={status === 'out' ? 'danger' : status === 'low' ? 'warning' : 'success'}>
              {t(status === 'out' ? 'dashboard.status.out' : status === 'low' ? 'dashboard.status.low' : 'dashboard.status.ok')}
            </Badge>
            {product.archived_at ? <Badge tone="neutral">{t('product.archived')}</Badge> : null}
            <span>{t('product.quantity')}: {product.quantity}</span>
          </p>
        </div>
        {canArchive ? (
          <Button
            variant={product.archived_at ? 'secondary' : 'danger'}
            onClick={() => setConfirmArchive(true)}
          >
            {t(product.archived_at ? 'product.restore' : 'product.archive')}
          </Button>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="text-lg font-semibold text-[var(--ink)]">
            {t('product.section.details')}
          </h2>

          {imageUrl ? (
            <div className="mt-4 flex items-center gap-3">
              <img src={imageUrl} alt={product.name} className="h-24 w-24 rounded-lg object-cover" />
              {canEdit ? (
                <Button variant="ghost" onClick={() => removePhoto.mutate()}>
                  {t('product.photo.remove')}
                </Button>
              ) : null}
            </div>
          ) : null}

          {canEdit ? (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <label className="inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-[var(--line-strong)] px-3 text-sm font-medium border-[var(--line-strong)]">
                {t('product.photo.upload')}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) photo.mutate(file)
                  }}
                />
              </label>
            </div>
          ) : null}

          {formError ? (
            <div className="mt-3"><Alert tone="error">{t(formError)}</Alert></div>
          ) : null}

          <form onSubmit={onSubmit} noValidate className="mt-5 grid gap-3 sm:grid-cols-2">
            {field('brand', 'product.field.brand')}
            {field('name', 'product.field.name')}
            {field('name_ar', 'product.field.name_ar')}
            {field('sku', 'product.field.sku')}
            {field('category', 'product.field.category')}
            {field('supplier', 'product.field.supplier')}
            {field('unit_price', 'product.field.unit_price', 'number')}
            {field('cost_price', 'product.field.cost_price', 'number')}
            {field('reorder_level', 'product.field.reorder_level', 'number')}
            {field('pieces_per_carton', 'product.field.pieces_per_carton', 'number')}
            {field('wattage', 'product.field.wattage')}
            {field('colour_temperature', 'product.field.colour_temperature')}
            <div className="sm:col-span-2">{field('notes', 'product.field.notes')}</div>
            {canEdit ? (
              <div className="sm:col-span-2">
                <Button type="submit" loading={save.isPending}>
                  {t('product.save')}
                </Button>
                {!canEditPrices ? (
                  <p className="mt-2 text-xs text-[var(--faint)]">{t('dashboard.threshold.adminOnly')}</p>
                ) : null}
              </div>
            ) : null}
          </form>
        </Card>

        <div className="flex flex-col gap-6">
          {canEdit && !product.archived_at ? (
            <>
              <Card>
                <h2 className="text-lg font-semibold text-[var(--ink)]">
                  {t('product.section.movement')}
                </h2>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium">{t('product.movement.direction')}</span>
                    <select
                      value={direction}
                      onChange={(event) => setDirection(event.target.value as MovementDirection)}
                      className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
                    >
                      <option value="in">{t('product.movement.in')}</option>
                      <option value="out">{t('product.movement.out')}</option>
                      <option value="adjustment">{t('product.movement.adjustment')}</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-medium">{t('product.movement.type')}</span>
                    <select
                      value={moveType}
                      onChange={(event) => setMoveType(event.target.value as StockMovement['type'])}
                      className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
                    >
                      {DIRECTION_TYPES[direction].map((type) => (
                        <option key={type} value={type}>{t(MOVEMENT_TYPE_KEY[type])}</option>
                      ))}
                    </select>
                  </label>
                  <TextField
                    label="product.movement.amount"
                    type="number"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                  />
                  <TextField
                    label="product.movement.reference"
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                  />
                </div>
                <div className="mt-3">
                  <TextField
                    label="product.movement.note"
                    value={moveNote}
                    onChange={(event) => setMoveNote(event.target.value)}
                  />
                </div>
                {role === 'admin' ? (
                  <label className="mt-3 flex items-center gap-2 text-xs text-[var(--muted)]">
                    <input
                      type="checkbox"
                      checked={allowNegative}
                      onChange={(event) => setAllowNegative(event.target.checked)}
                    />
                    {t('product.movement.allowNegative')}
                  </label>
                ) : null}
                <Button
                  className="mt-4"
                  loading={move.isPending}
                  disabled={parseMovementAmount(direction, amount) === null}
                  onClick={() => move.mutate()}
                >
                  {t('product.movement.submit')}
                </Button>
              </Card>

              <Card>
                <h2 className="text-lg font-semibold text-[var(--ink)]">
                  {t('product.section.stocktake')}
                </h2>
                <p className="mt-1 text-xs text-[var(--faint)]">{t('product.stocktake.help')}</p>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <TextField
                    label="product.stocktake.counted"
                    type="number"
                    value={counted}
                    onChange={(event) => setCounted(event.target.value)}
                  />
                  <TextField
                    label="product.movement.note"
                    value={countNote}
                    onChange={(event) => setCountNote(event.target.value)}
                  />
                </div>
                <Button
                  className="mt-4"
                  variant="secondary"
                  loading={stocktake.isPending}
                  disabled={counted.trim() === '' || Number(counted) < 0}
                  onClick={() => stocktake.mutate()}
                >
                  {t('product.stocktake.submit')}
                </Button>
              </Card>
            </>
          ) : null}
        </div>
      </div>

      <Card>
        <h2 className="text-lg font-semibold text-[var(--ink)]">
          {t('product.section.history')}
        </h2>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('product.history.type')}</span>
            <select
              value={historyType}
              onChange={(event) => {
                setHistoryType(event.target.value)
                setHistoryPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            >
              <option value="">{t('product.history.allTypes')}</option>
              {(Object.keys(MOVEMENT_TYPE_KEY) as StockMovement['type'][]).map((type) => (
                <option key={type} value={type}>{t(MOVEMENT_TYPE_KEY[type])}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('product.history.from')}</span>
            <input
              type="date"
              value={historyFrom}
              onChange={(event) => {
                setHistoryFrom(event.target.value)
                setHistoryPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('product.history.to')}</span>
            <input
              type="date"
              value={historyTo}
              onChange={(event) => {
                setHistoryTo(event.target.value)
                setHistoryPage(0)
              }}
              className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            />
          </label>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">{t('product.history.date')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.history.change')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.history.type')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.history.reference')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.history.note')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('product.history.user')}</th>
              </tr>
            </thead>
            <tbody>
              {(movements.data?.items ?? []).map((entry) => (
                <tr key={entry.id} className="border-t border-[var(--line)]">
                  <td className="px-3 py-2">
                    {formatDate(entry.created_at, language, { dateStyle: 'medium', timeStyle: 'short' })}
                  </td>
                  <td className={`px-3 py-2 font-semibold tabular-nums ${entry.change > 0 ? 'text-[var(--ok)] text-[var(--ok)]' : 'text-[var(--bad)] text-[var(--bad)]'}`}>
                    {entry.change > 0 ? '+' : ''}{entry.change}
                  </td>
                  <td className="px-3 py-2">{t(MOVEMENT_TYPE_KEY[entry.type])}</td>
                  <td dir="auto" className="px-3 py-2">{entry.reference ?? '—'}</td>
                  <td dir="auto" className="px-3 py-2">{entry.note ?? '—'}</td>
                  <td className="px-3 py-2">{entry.actor}</td>
                </tr>
              ))}
              {(movements.data?.items ?? []).length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-8 text-center text-[var(--faint)]">
                    {movements.isLoading ? t('common.loading') : t('product.history.empty')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex items-center justify-end gap-2 text-xs">
          <Button
            variant="secondary"
            disabled={historyPage === 0}
            onClick={() => setHistoryPage((page) => Math.max(0, page - 1))}
          >
            {t('product.history.prev')}
          </Button>
          <span>{historyPage + 1} / {historyPages}</span>
          <Button
            variant="secondary"
            disabled={historyPage >= historyPages - 1}
            onClick={() => setHistoryPage((page) => Math.min(historyPages - 1, page + 1))}
          >
            {t('product.history.next')}
          </Button>
        </div>
      </Card>

      <Card>
        <h2 className="text-lg font-semibold text-[var(--ink)]">
          {t('product.section.priceHistory')}
        </h2>
        {(priceHistory.data ?? []).length === 0 ? (
          <p className="mt-3 text-sm text-[var(--faint)]">{t('product.priceHistory.empty')}</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start">{t('product.history.date')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('product.history.user')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('product.priceHistory.price')}</th>
                  <th scope="col" className="px-3 py-2 text-start">{t('product.priceHistory.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {priceHistory.data?.map((change) => (
                  <tr key={change.id} className="border-t border-[var(--line)]">
                    <td className="px-3 py-2">
                      {formatDate(change.created_at, language, { dateStyle: 'medium', timeStyle: 'short' })}
                    </td>
                    <td className="px-3 py-2">{change.actor}</td>
                    <td className="px-3 py-2">
                      {change.old_price === change.new_price
                        ? '—'
                        : `${formatMoney(change.old_price, language, settingsQuery.data?.currency ?? 'SAR')} → ${formatMoney(change.new_price, language, settingsQuery.data?.currency ?? 'SAR')}`}
                    </td>
                    <td className="px-3 py-2">
                      {change.old_cost === change.new_cost
                        ? '—'
                        : `${formatMoney(change.old_cost, language, settingsQuery.data?.currency ?? 'SAR')} → ${formatMoney(change.new_cost, language, settingsQuery.data?.currency ?? 'SAR')}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirmArchive}
        title={t(product.archived_at ? 'product.restore' : 'product.archiveConfirmTitle')}
        confirmLabel={t(product.archived_at ? 'product.restore' : 'product.archive')}
        cancelLabel={t('common.cancel')}
        busy={archive.isPending}
        danger={!product.archived_at}
        onCancel={() => setConfirmArchive(false)}
        onConfirm={() => archive.mutate()}
      >
        {product.archived_at ? product.name : t('product.archiveConfirmBody')}
      </ConfirmDialog>
    </div>
  )
}

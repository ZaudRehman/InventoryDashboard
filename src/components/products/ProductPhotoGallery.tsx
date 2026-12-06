import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Camera, ChevronLeft, ChevronRight, ImagePlus, X } from 'lucide-react'
import { Alert } from '../ui/Alert'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { supabase } from '../../lib/supabase'
import { cn } from '../../lib/utils'
import { makePhotoPaths, preparePhoto, validatePhotoFile } from '../../lib/product-photos'
import type { ProductImage } from '../../types/database'
import { useToast } from '../ui/ToastProvider'

type UploadState = {
  id: string
  name: string
  progress: number
  error: string | null
}

function placeholder(brand: string): string {
  const value = brand.trim()
  return value ? value.charAt(0).toUpperCase() : '?'
}

export function ProductPhotoGallery({
  productId,
  productName,
  brand,
  canEdit,
  onChanged,
}: {
  productId: string
  productName: string
  brand: string
  canEdit: boolean
  onChanged?: () => void
}) {
  const { t } = useI18n()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const touchStart = useRef<number | null>(null)
  const dragIndex = useRef<number | null>(null)
  const [uploads, setUploads] = useState<UploadState[]>([])
  const [lightbox, setLightbox] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ProductImage | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [failedPaths, setFailedPaths] = useState<Set<string>>(new Set())

  const photosQuery = useQuery({
    queryKey: ['product-images', productId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('product_images')
        .select('*')
        .eq('product_id', productId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true })
      if (error) throw error
      return (data ?? []) as ProductImage[]
    },
  })

  const photos = photosQuery.data ?? []
  const primaryIndex = Math.max(
    0,
    photos.findIndex((photo) => photo.is_primary),
  )
  const primary = photos[primaryIndex] ?? null

  useEffect(() => {
    if (typeof supabase.channel !== 'function') return
    const channel = supabase
      .channel(`product-images-${productId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'product_images',
          filter: `product_id=eq.${productId}`,
        },
        () => {
          void queryClient.invalidateQueries({ queryKey: ['product-images', productId] })
        },
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(channel)
    }
  }, [productId, queryClient])

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['product-images', productId] })
    void queryClient.invalidateQueries({ queryKey: ['inventory'] })
    onChanged?.()
  }

  const urlFor = (path: string) => supabase.storage.from('product-photos').getPublicUrl(path).data.publicUrl

  function patchUpload(id: string, patch: Partial<UploadState>) {
    setUploads((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }

  async function uploadFile(file: File) {
    const invalid = validatePhotoFile(file)
    const id = crypto.randomUUID()
    setUploads((current) => [
      ...current,
      {
        id,
        name: file.name,
        progress: invalid ? 100 : 8,
        error: invalid ? t(invalid as TranslationKey, { name: file.name }) : null,
      },
    ])
    if (invalid) return

    let mainPath = ''
    let thumbPath = ''
    try {
      const prepared = await preparePhoto(file)
      patchUpload(id, { progress: 28 })
      const paths = makePhotoPaths(productId, id, prepared.extension)
      mainPath = paths.main
      thumbPath = paths.thumb
      const mime = prepared.extension === 'webp' ? 'image/webp' : 'image/jpeg'

      const mainUpload = await supabase.storage
        .from('product-photos')
        .upload(mainPath, prepared.main, { contentType: mime, upsert: false })
      if (mainUpload.error) throw mainUpload.error
      patchUpload(id, { progress: 58 })

      const thumbUpload = await supabase.storage
        .from('product-photos')
        .upload(thumbPath, prepared.thumb, { contentType: mime, upsert: false })
      if (thumbUpload.error) throw thumbUpload.error
      patchUpload(id, { progress: 78 })

      const { error: insertError } = await supabase.from('product_images').insert({
        product_id: productId,
        main_path: mainPath,
        thumb_path: thumbPath,
        width: prepared.width,
        height: prepared.height,
        file_size: prepared.main.size,
        is_primary: photos.length === 0,
        sort_order: photos.length,
        uploaded_by: (await supabase.auth.getUser()).data.user?.id ?? null,
      })
      if (insertError) throw insertError
      patchUpload(id, { progress: 100 })
      refresh()
    } catch (error) {
      await supabase.storage.from('product-photos').remove([mainPath, thumbPath].filter(Boolean))
      const message = error instanceof Error && error.message.startsWith('product.photo.')
        ? t(error.message as TranslationKey, { name: file.name })
        : t('product.photo.failed', { name: file.name })
      patchUpload(id, { progress: 100, error: message })
    }
  }

  async function addFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) await uploadFile(file)
  }

  async function setPrimary(photo: ProductImage) {
    const { error } = await supabase.rpc('admin_set_primary_photo', { p_id: photo.id })
    if (error) {
      showToast(error.message, 'error')
      return
    }
    refresh()
  }

  async function reorder(toIndex: number) {
    const from = dragIndex.current
    dragIndex.current = null
    if (from === null || from === toIndex) return
    const next = [...photos]
    const [moved] = next.splice(from, 1)
    if (!moved) return
    next.splice(toIndex, 0, moved)
    const { error } = await supabase.rpc('admin_reorder_photos', {
      p_product_id: productId,
      p_order: next.map((photo) => photo.id),
    })
    if (error) {
      showToast(error.message, 'error')
      return
    }
    refresh()
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    const { data, error } = await supabase.rpc('admin_delete_photo', { p_id: deleteTarget.id })
    if (!error && data) {
      await supabase.storage.from('product-photos').remove([data.main, data.thumb])
      showToast(t('product.photo.deleted'), 'success')
      if (lightbox !== null) setLightbox(null)
      refresh()
    } else if (error) {
      showToast(error.message, 'error')
    }
    setDeleting(false)
    setDeleteTarget(null)
  }

  useEffect(() => {
    if (!canEdit) return
    function onPaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'))
      if (files.length) {
        event.preventDefault()
        void addFiles(files)
      }
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  })

  useEffect(() => {
    if (lightbox === null) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setLightbox(null)
      if (event.key === 'ArrowRight') setLightbox((current) => (current === null ? null : Math.min(current + 1, photos.length - 1)))
      if (event.key === 'ArrowLeft') setLightbox((current) => (current === null ? null : Math.max(current - 1, 0)))
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [lightbox, photos.length])

  const lightboxPhoto = lightbox === null ? null : photos[lightbox]

  return (
    <section
      className={cn(
        'panel overflow-hidden',
        canEdit ? 'hover:border-[var(--line-strong)]' : '',
      )}
      onDragOver={(event) => {
        if (!canEdit) return
        event.preventDefault()
      }}
      onDrop={(event) => {
        if (!canEdit) return
        event.preventDefault()
        void addFiles(event.dataTransfer.files)
      }}
    >
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--line)] px-5 py-4 md:px-6">
        <div>
          <p className="eyebrow">{t('product.photo.media')}</p>
          <h2 className="section-title mt-2">{t('product.photo.gallery')}</h2>
        </div>
        <div className="flex items-center gap-3">
          <span className="num text-[10px] text-[var(--faint)]">
            {String(photos.length).padStart(2, '0')}
          </span>
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-sm border border-[var(--line-strong)] px-3 text-[13px] hover:bg-[var(--surface-2)]">
                <ImagePlus size={15} />
                {t('product.photo.upload')}
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="sr-only"
                  onChange={(event) => {
                    const files = event.target.files
                    event.target.value = ''
                    if (files?.length) void addFiles(files)
                  }}
                />
              </label>
              <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-sm border border-[var(--line-strong)] px-3 text-[13px] hover:bg-[var(--surface-2)] lg:hidden">
                <Camera size={15} />
                {t('product.photo.take')}
                <input
                  ref={cameraRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="sr-only"
                  onChange={(event) => {
                    const files = event.target.files
                    event.target.value = ''
                    if (files?.length) void addFiles(files)
                  }}
                />
              </label>
            </div>
          ) : null}
        </div>
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_112px]">
        <div className="flex min-h-72 items-center justify-center bg-[var(--surface-2)] p-5 md:min-h-96 md:p-8">
          {primary && !failedPaths.has(primary.id) ? (
            <button
              type="button"
              onClick={() => setLightbox(primaryIndex)}
              className="flex h-full w-full items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <img
                src={urlFor(primary.main_path)}
                alt={productName}
                onError={() => setFailedPaths((current) => new Set(current).add(primary.id))}
                className="max-h-[420px] w-full object-contain"
              />
            </button>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <span className="flex h-20 w-20 items-center justify-center rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] font-mono text-2xl">
                {placeholder(brand)}
              </span>
              <p className="max-w-sm text-[12px] text-[var(--muted)]">{t('product.photo.empty')}</p>
            </div>
          )}
        </div>

        <div className="flex gap-2 overflow-x-auto border-t border-[var(--line)] p-3 lg:flex-col lg:border-s lg:border-t-0">
          {photos.map((photo, index) => {
            const isPrimary = index === primaryIndex
            const failed = failedPaths.has(photo.id)
            return (
              <div
                key={photo.id}
                draggable={canEdit}
                onDragStart={() => { dragIndex.current = index }}
                onDragOver={(event) => { if (canEdit) event.preventDefault() }}
                onDrop={(event) => {
                  event.preventDefault()
                  void reorder(index)
                }}
                className={cn(
                  'group relative h-16 w-16 shrink-0 overflow-hidden rounded-sm border bg-[var(--surface-2)] lg:h-20 lg:w-full',
                  isPrimary ? 'border-[var(--ink)]' : 'border-[var(--line)]',
                  canEdit ? 'cursor-grab' : '',
                )}
              >
                <button
                  type="button"
                  onClick={() => setLightbox(index)}
                  aria-label={`${productName} ${index + 1}`}
                  className="absolute inset-0 h-full w-full"
                >
                  {failed ? (
                    <span className="flex h-full w-full items-center justify-center font-mono text-[11px]">{placeholder(brand)}</span>
                  ) : (
                    <img
                      src={urlFor(photo.thumb_path)}
                      alt={productName}
                      loading="lazy"
                      onError={() => setFailedPaths((current) => new Set(current).add(photo.id))}
                      className="h-full w-full object-cover"
                    />
                  )}
                </button>
                {isPrimary ? (
                  <span className="absolute bottom-0 start-0 bg-[var(--ink)] px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-wider text-[var(--page)]">
                    {t('product.photo.primary')}
                  </span>
                ) : null}
                {canEdit ? (
                  <div className="absolute end-0 top-0 flex flex-col gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={() => void setPrimary(photo)}
                      aria-label={t('product.photo.makePrimary')}
                      className="bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[9px] hover:bg-[var(--accent-soft)]"
                    >
                      ★
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(photo)}
                      aria-label={t('product.photo.delete')}
                      className="bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--bad)] hover:bg-[var(--bad-soft)]"
                    >
                      ×
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>

      {photosQuery.isError ? (
        <div className="border-t border-[var(--line)] px-5 py-3">
          <Alert tone="error">{t('product.photo.uploadFailed')}</Alert>
        </div>
      ) : null}

      {uploads.length > 0 ? (
        <div className="space-y-2 border-t border-[var(--line)] px-5 py-4">
          {uploads.map((upload) => (
            <div key={upload.id} className="rounded-sm border border-[var(--line)] px-3 py-2">
              <div className="flex items-center justify-between gap-3 text-[12px]">
                <span className="truncate">{upload.name}</span>
                <span className="num text-[10px] text-[var(--faint)]">{upload.progress}%</span>
              </div>
              <div className="mt-1 h-1 w-full bg-[var(--surface-2)]">
                <div
                  className={cn('h-full transition-all', upload.error ? 'bg-[var(--bad)]' : 'bg-[var(--ink)]')}
                  style={{ width: `${upload.progress}%` }}
                />
              </div>
              {upload.error ? <p className="mt-1 text-[11px] text-[var(--bad)]">{upload.error}</p> : null}
            </div>
          ))}
        </div>
      ) : null}

      {lightboxPhoto ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--ink)]/90 p-6"
          onClick={() => setLightbox(null)}
          onTouchStart={(event) => { touchStart.current = event.touches[0]?.clientX ?? null }}
          onTouchEnd={(event) => {
            if (touchStart.current === null) return
            const delta = (event.changedTouches[0]?.clientX ?? 0) - touchStart.current
            if (Math.abs(delta) > 50) {
              setLightbox((current) => {
                if (current === null) return null
                return Math.min(Math.max(current + (delta < 0 ? 1 : -1), 0), photos.length - 1)
              })
            }
            touchStart.current = null
          }}
        >
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={() => setLightbox(null)}
            className="absolute end-5 top-5 rounded-sm p-2 text-[var(--page)]"
          >
            <X size={22} />
          </button>
          {lightbox !== null && lightbox > 0 ? (
            <button
              type="button"
              aria-label={t('product.photo.previous')}
              onClick={(event) => { event.stopPropagation(); setLightbox(lightbox - 1) }}
              className="absolute start-4 rounded-sm p-3 text-[var(--page)]"
            >
              <ChevronLeft size={28} />
            </button>
          ) : null}
          <img
            src={urlFor(lightboxPhoto.main_path)}
            alt={productName}
            onClick={(event) => event.stopPropagation()}
            className="max-h-[88vh] max-w-[90vw] object-contain"
          />
          {lightbox !== null && lightbox < photos.length - 1 ? (
            <button
              type="button"
              aria-label={t('product.photo.next')}
              onClick={(event) => { event.stopPropagation(); setLightbox(lightbox + 1) }}
              className="absolute end-4 rounded-sm p-3 text-[var(--page)]"
            >
              <ChevronRight size={28} />
            </button>
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={t('product.photo.delete')}
        confirmLabel={t('product.photo.delete')}
        cancelLabel={t('common.cancel')}
        busy={deleting}
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      >
        <p className="text-[13px] text-[var(--muted)]">{deleteTarget?.main_path.split('/').pop()}</p>
      </ConfirmDialog>
    </section>
  )
}

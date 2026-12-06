import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { PageHeader } from '../components/layout/PageHeader'
import { DocumentConvertModal } from '../components/invoicing/DocumentConvertModal'
import { DocumentPdfPanel } from '../components/invoicing/DocumentPdfPanel'
import { DownloadPdfButton } from '../components/invoicing/DownloadPdfButton'
import { ButtonLink } from '../components/ui/ButtonLink'
import { Card } from '../components/ui/Card'
import { Modal } from '../components/ui/Modal'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { hasPermission } from '../lib/auth/permissions'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { DOCUMENT_STATUS_KEY } from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import {
  buildQuotationWhatsAppText,
  copyToClipboard,
} from '../lib/quotations'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { DocumentStatus, Settings } from '../types/database'

type Tab = 'overview' | 'versions' | 'files' | 'history'

export function QuotationDetailPage() {
  const { id = '' } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { t, language } = useI18n()
  const { role } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const canEdit = hasPermission(role, 'documents.create')

  const [tab, setTab] = useState<Tab>('overview')
  const [showPhotos, setShowPhotos] = useState(false)
  const [convertOpen, setConvertOpen] = useState(false)
  const [outcome, setOutcome] = useState<{ status: 'accepted' | 'rejected'; note: string } | null>(null)
  const [extendOpen, setExtendOpen] = useState(false)
  const [extendDate, setExtendDate] = useState('')

  const documentQuery = useQuery({
    queryKey: ['document', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document', { p_id: id })
      if (error) throw error
      return data
    },
  })

  useEffect(() => {
    const flag = (documentQuery.data as { document?: { show_photos?: boolean } } | null)?.document?.show_photos
    setShowPhotos(Boolean(flag))
  }, [documentQuery.data])

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  const salesmen = useQuery({
    queryKey: ['salesmen'],
    queryFn: async () => {
      const { data, error } = await supabase.from('salesmen').select('*')
      if (error) throw error
      return data
    },
  })

  const versions = useQuery({
    queryKey: ['quotation-versions', id],
    queryFn: async () => {
      const number = (documentQuery.data as { document?: { number?: string } } | null)?.document?.number ?? ''
      const { data, error } = await supabase.rpc('get_documents', {
        p_type: 'quotation',
        p_search: number,
        p_limit: 50,
        p_is_current: null,
      })
      if (error) throw error
      return data.items.filter((item) => item.number === number)
    },
    enabled: Boolean(documentQuery.data),
  })

  const files = useQuery({
    queryKey: ['quotation-files', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('document_files').select('*').eq('document_id', id)
      if (error) throw error
      return data
    },
  })

  const audit = useQuery({
    queryKey: ['quotation-audit', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('audit_log')
        .select('*')
        .eq('record_id', id)
        .order('created_at', { ascending: false })
        .limit(50)
      if (error) throw error
      return data
    },
  })

  const snapshotQuery = useQuery({
    queryKey: ['quotation-snapshot', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document_snapshot', { p_document_id: id })
      if (error) throw error
      return data
    },
    enabled: canEdit,
  })

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['document', id] })
    void queryClient.invalidateQueries({ queryKey: ['quotations'] })
    void queryClient.invalidateQueries({ queryKey: ['quotation-versions', id] })
    void queryClient.invalidateQueries({ queryKey: ['quotation-files', id] })
    void queryClient.invalidateQueries({ queryKey: ['quotation-audit', id] })
    void queryClient.invalidateQueries({ queryKey: ['quotation-snapshot', id] })
  }

  const statusMutation = useMutation({
    mutationFn: async ({ status, note }: { status: DocumentStatus; note?: string }) => {
      const { error } = await supabase.rpc('set_quotation_status', {
        p_id: id,
        p_status: status,
        p_note: note || undefined,
        p_via: status === 'sent' ? 'app' : undefined,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setOutcome(null)
      showToast(t('quotation.action.statusUpdated'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const extend = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('extend_quotation_validity', {
        p_id: id,
        p_valid_until: extendDate,
      })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      setExtendOpen(false)
      showToast(t('product.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const deleteDraft = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('delete_quotation_draft', { p_id: id })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['quotations'] })
      navigate('/quotations')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  const photoSwitch = useMutation({
    mutationFn: async (value: boolean) => {
      const { error } = await supabase.rpc('set_document_photos', { p_id: id, p_show: value })
      if (error) throw error
    },
    onSuccess: () => {
      invalidate()
      showToast(t('product.saved'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  if (documentQuery.isLoading || settings.isLoading) {
    return <p className="text-sm text-[var(--faint)]">{t('common.loading')}</p>
  }
  const detail = documentQuery.data
  if (!detail) return <Alert tone="error">{t('quotation.notFound')}</Alert>

  const doc = detail.document
  const currency = settings.data?.currency ?? 'SAR'
  const statusKey = DOCUMENT_STATUS_KEY[doc.status] as TranslationKey

  const daysLeft = doc.valid_until
    ? Math.ceil((new Date(`${doc.valid_until}T23:59:59+03:00`).getTime() - Date.now()) / 86_400_000)
    : null

  return (
    <div className="space-y-8">
      <PageHeader
        index="05.1"
        eyebrow="Documents"
        title={`${t('quotation.detail.title', { number: doc.number })}${doc.version > 1 ? ` (Rev ${doc.version})` : ''}`}
        subtitle={`${formatDate(doc.issue_date, language)} · ${formatMoney(doc.total, language, currency)}`}
        actions={
          <>
            <Link to="/quotations" className="text-[12px] text-[var(--muted)] hover:text-[var(--ink)]">
              ← {t('quotation.back')}
            </Link>
            {doc.converted_invoice_id ? (
              <ButtonLink to={`/invoices/${doc.converted_invoice_id}`} variant="secondary">
                {t('quotation.status.converted')}
              </ButtonLink>
            ) : null}
            <DownloadPdfButton
              documentId={id}
              title={t('quotation.print.title')}
            />
            {doc.status === 'draft' && canEdit ? (
              <Button variant="danger" loading={deleteDraft.isPending} onClick={() => deleteDraft.mutate()}>
                {t('quotation.action.deleteDraft')}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <Badge tone="info">{t(statusKey)}</Badge>
        {daysLeft !== null && doc.status === 'sent' ? (
          <Badge tone={daysLeft <= 2 ? 'warning' : 'success'}>
            {daysLeft <= 0 ? t('quotation.valid.expiresToday') : t('quotation.valid.daysLeft', { count: daysLeft })}
          </Badge>
        ) : null}
        {canEdit ? (
          <label className="flex items-center gap-2 text-[12px]">
            <input
              type="checkbox"
              checked={showPhotos}
              disabled={photoSwitch.isPending}
              onChange={(event) => {
                setShowPhotos(event.target.checked)
                photoSwitch.mutate(event.target.checked)
              }}
            />
            {t('doc.showPhotos')}
          </label>
        ) : null}
      </div>

      {canEdit ? (
        <Card>
          <div className="flex flex-wrap gap-2">
            {doc.status === 'draft' ? (
              <Button loading={statusMutation.isPending} onClick={() => statusMutation.mutate({ status: 'sent' })}>
                {t('quotation.action.send')}
              </Button>
            ) : null}
            {doc.status === 'sent' ? (
              <>
                <Button variant="secondary" onClick={() => setOutcome({ status: 'accepted', note: '' })}>{t('quotation.action.accept')}</Button>
                <Button variant="danger" onClick={() => setOutcome({ status: 'rejected', note: '' })}>{t('quotation.action.reject')}</Button>
                <Button variant="secondary" onClick={() => navigate(`/quotations/${id}/revise`)}>{t('quotation.action.revise')}</Button>
                <Button variant="secondary" onClick={() => { setExtendDate(doc.valid_until ?? ''); setExtendOpen(true) }}>{t('quotation.action.extend')}</Button>
                <Button onClick={() => setConvertOpen(true)}>{t('quotation.action.convert')}</Button>
              </>
            ) : null}
            {doc.status === 'accepted' && !doc.converted_invoice_id ? (
              <Button onClick={() => setConvertOpen(true)}>{t('quotation.action.convert')}</Button>
            ) : null}
            {doc.status === 'expired' ? (
              <>
                <Button variant="secondary" onClick={() => { setExtendDate(doc.valid_until ?? ''); setExtendOpen(true) }}>{t('quotation.action.extend')}</Button>
                <Button variant="secondary" onClick={() => navigate(`/quotations/${id}/revise`)}>{t('quotation.action.revise')}</Button>
              </>
            ) : null}
            <Button
              variant="secondary"
              onClick={() => {
                const text = buildQuotationWhatsAppText(
                  detail,
                  settings.data ?? ({ vat_rate: 15, currency: 'SAR' } as Settings),
                  salesmen.data?.find((person) => person.id === doc.salesman_id) ?? null,
                )
                void copyToClipboard(text).then((ok) =>
                  showToast(t(ok ? 'quotation.whatsappCopied' : 'toast.actionFailed'), ok ? 'success' : 'error'),
                )
              }}
            >
              {t('whatsapp.copyText')}
            </Button>
            {snapshotQuery.data ? (
              <Button variant="ghost" loading={false} onClick={() => undefined} title={t('quotation.snapshot.view')}>
                {t('quotation.snapshot.view')}
              </Button>
            ) : null}
          </div>
        </Card>
      ) : null}

      <div className="flex gap-4 border-b border-[var(--line)]">
        {(['overview', 'versions', 'files', 'history'] as Tab[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={[
              'min-h-11 border-b-2 px-3 text-[13px] transition-colors',
              tab === key
                ? 'border-[var(--ink)] font-medium text-[var(--ink)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]',
            ].join(' ')}
          >
            {t(`quotation.detail.tabs.${key}` as TranslationKey)}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
          <Card>
            <h2 className="section-title">{t('invoice.detail.lines')}</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="bg-[var(--surface-2)] text-xs font-semibold">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.item')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.qty')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.price')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.discount')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.vat')}</th>
                    <th scope="col" className="px-3 py-2 text-start">{t('quotation.print.amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.lines.map((line) => (
                    <tr key={line.id} className="border-t border-[var(--line)]">
                      <td dir="auto" className="px-3 py-2">{line.description}</td>
                      <td className="px-3 py-2 tabular-nums">{line.quantity}</td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(line.unit_price, language, currency)}</td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(line.discount, language, currency)}</td>
                      <td className="px-3 py-2 tabular-nums">{line.vat_rate}%</td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(line.line_total, language, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <div className="flex flex-col gap-6">
            <Card>
              <h2 className="section-title">{t('invoice.detail.totals')}</h2>
              <dl className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.subtotal')}</dt><dd className="tabular-nums">{formatMoney(doc.subtotal, language, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.discount')}</dt><dd className="tabular-nums">− {formatMoney(doc.discount, language, currency)}</dd></div>
                <div className="flex justify-between"><dt className="text-[var(--faint)]">{t('invoice.field.vat')}</dt><dd className="tabular-nums">{formatMoney(doc.vat_amount, language, currency)}</dd></div>
                <div className="flex justify-between border-t border-[var(--line)] pt-2 text-base font-bold"><dt>{t('invoice.field.total')}</dt><dd className="tabular-nums">{formatMoney(doc.total, language, currency)}</dd></div>
              </dl>
            </Card>
            <Card>
              <h2 className="section-title">{t('invoice.field.customer')}</h2>
              <p dir="auto" className="mt-2 font-medium">{detail.customer.name_ar || detail.customer.name}</p>
              {detail.customer.vat_number ? <p dir="ltr" className="text-xs">{detail.customer.vat_number}</p> : null}
              {detail.customer.address ? <p dir="auto" className="text-xs whitespace-pre-line">{detail.customer.address}</p> : null}
            </Card>
            <DocumentPdfPanel documentId={id} number={doc.number} title={t('quotation.print.title')} />
          </div>
        </div>
      ) : null}

      {tab === 'versions' ? (
        <Card>
          <h2 className="section-title">{t('quotation.versions.title')}</h2>
          <ul className="mt-4 divide-y divide-[var(--line)]">
            {(versions.data ?? []).map((version) => (
              <li key={version.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-[13px]">
                <span>
                  <Link to={`/quotations/${version.id}`} className="font-medium text-[var(--accent)] hover:underline">
                    v{version.version}
                  </Link>
                  {' · '}{formatDate(version.issue_date, language)} · {formatMoney(version.total, language, currency)}
                </span>
                <span className="flex items-center gap-3">
                  <Badge tone={version.status === 'sent' ? 'info' : 'neutral'}>{t(DOCUMENT_STATUS_KEY[version.status] as TranslationKey)}</Badge>
                  {version.is_current ? <Badge tone="success">{t('quotation.versions.current')}</Badge> : null}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {tab === 'files' ? (
        <Card>
          <h2 className="section-title">{t('quotation.files.title')}</h2>
          <ul className="mt-4 divide-y divide-[var(--line)]">
            {(files.data ?? []).map((file) => (
              <li key={file.id} className="flex flex-wrap justify-between gap-3 py-3 text-[13px]">
                <span>{file.kind} · {file.path.split('/').pop()}</span>
                <span className="num text-[11px] text-[var(--faint)]">{file.sha256.slice(0, 12)}</span>
              </li>
            ))}
          </ul>
          {files.data?.length === 0 ? <p className="mt-4 text-[12px] text-[var(--faint)]">{t('common.noResults')}</p> : null}
        </Card>
      ) : null}

      {tab === 'history' ? (
        <Card>
          <h2 className="section-title">{t('invoice.detail.tabs.history')}</h2>
          <ul className="mt-4 divide-y divide-[var(--line)]">
            {(audit.data ?? []).map((entry) => (
              <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-2 text-[12px]">
                <span>{String((entry as { action?: string }).action ?? '')}</span>
                <span className="num text-[var(--faint)]">{formatDate(entry.created_at, language, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Modal open={outcome !== null} title={outcome?.status === 'accepted' ? t('quotation.action.accept') : t('quotation.action.reject')} onClose={() => setOutcome(null)}>
        <TextField
          label={outcome?.status === 'accepted' ? 'quotation.accept.note' : 'quotation.reject.reason'}
          value={outcome?.note ?? ''}
          onChange={(event) => setOutcome((current) => (current ? { ...current, note: event.target.value } : current))}
        />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setOutcome(null)}>{t('common.cancel')}</Button>
          <Button
            loading={statusMutation.isPending}
            disabled={outcome?.status === 'rejected' && !outcome.note.trim()}
            onClick={() => {
              if (!outcome) return
              statusMutation.mutate({ status: outcome.status, note: outcome.note })
            }}
          >
            {t('common.save')}
          </Button>
        </div>
      </Modal>

      <Modal open={extendOpen} title={t('quotation.action.extend')} onClose={() => setExtendOpen(false)}>
        <input
          type="date"
          value={extendDate}
          onChange={(event) => setExtendDate(event.target.value)}
          className="min-h-11 w-full rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-[13px]"
        />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setExtendOpen(false)}>{t('common.cancel')}</Button>
          <Button loading={extend.isPending} disabled={!extendDate} onClick={() => extend.mutate()}>{t('common.save')}</Button>
        </div>
      </Modal>

      <DocumentConvertModal
        open={convertOpen}
        quotationId={id}
        onClose={() => setConvertOpen(false)}
        onConverted={(result) => {
          invalidate()
          showToast(t('quotation.action.converted', { number: result.number }), 'success')
          navigate(`/invoices/${result.id}`)
        }}
      />
    </div>
  )
}

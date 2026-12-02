import { useQuery } from '@tanstack/react-query'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { formatMoney } from '../lib/inventory'
import { QUOTATION_STATUS_KEY, buildQuotationSnapshot } from '../lib/quotations'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { DocumentDetail, QuotationSnapshot, Settings } from '../types/database'

function DocumentSheet({
  data,
  language,
  t,
  logoUrl,
}: {
  data: QuotationSnapshot
  language: 'en' | 'ar'
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string
  logoUrl: string | null
}) {
  const currency = data.currency || 'SAR'
  const statusKey = QUOTATION_STATUS_KEY[data.status as keyof typeof QUOTATION_STATUS_KEY]
  return (
    <article
      dir={language === 'ar' ? 'rtl' : 'ltr'}
      className="mx-auto max-w-[210mm] bg-[var(--surface)] p-10 text-[var(--ink)] shadow-sm"
      style={{ minHeight: '297mm' }}
    >
      <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-[var(--ink)] pb-6">
        <div className="flex items-start gap-4">
          {logoUrl ? <img src={logoUrl} alt="Logo" className="h-16 w-16 object-contain" /> : null}
          <div>
            <h1 className="text-2xl font-bold">
              {language === 'ar' ? data.company.name_ar || data.company.name : data.company.name || '—'}
            </h1>
            <p className="mt-1 text-xs whitespace-pre-line">{data.company.address}</p>
            {data.company.vat_number ? <p dir="ltr" className="text-xs">VAT: {data.company.vat_number}</p> : null}
            {data.company.commercial_registration ? <p dir="ltr" className="text-xs">CR: {data.company.commercial_registration}</p> : null}
          </div>
        </div>
        <div className="text-end">
          <h2 className="text-xl font-semibold">{t('quotation.print.title')}</h2>
          <p dir="ltr" className="mt-2 text-sm font-semibold">{data.number}</p>
          <p className="text-xs">{statusKey ? t(statusKey) : data.status}</p>
          <p className="text-xs">{t('quotation.print.date')}: {formatDate(data.issue_date, language)}</p>
          <p className="text-xs">{t('quotation.print.validUntil')}: {data.valid_until ? formatDate(data.valid_until, language) : '—'}</p>
          <p className="text-xs">{t('quotation.print.version')}: {data.version}</p>
        </div>
      </header>

      <section className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-[var(--line-strong)] p-4">
          <p className="text-xs font-semibold uppercase text-[var(--faint)]">{t('quotation.print.seller')}</p>
          <p className="mt-1 font-semibold">{language === 'ar' ? data.company.name_ar || data.company.name : data.company.name}</p>
          <p className="text-xs whitespace-pre-line">{data.company.address}</p>
          {data.company.vat_number ? <p dir="ltr" className="text-xs">{data.company.vat_number}</p> : null}
        </div>
        <div className="rounded-lg border border-[var(--line-strong)] p-4">
          <p className="text-xs font-semibold uppercase text-[var(--faint)]">{t('quotation.print.buyer')}</p>
          <p dir="auto" className="mt-1 font-semibold">{language === 'ar' ? data.customer.name_ar || data.customer.name : data.customer.name}</p>
          {!language || language === 'en' ? (
            data.customer.name_ar ? <p dir="rtl" className="text-xs">{data.customer.name_ar}</p> : null
          ) : null}
          <p className="text-xs whitespace-pre-line">{data.customer.address}</p>
          {data.customer.vat_number ? <p dir="ltr" className="text-xs">VAT: {data.customer.vat_number}</p> : null}
        </div>
      </section>

      <table className="mt-8 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b-2 border-[var(--ink)] text-xs font-semibold">
            <th scope="col" className="py-2 text-start">{t('quotation.print.item')}</th>
            <th scope="col" className="py-2 text-end">{t('quotation.print.qty')}</th>
            <th scope="col" className="py-2 text-end">{t('quotation.print.price')}</th>
            <th scope="col" className="py-2 text-end">{t('quotation.print.discount')}</th>
            <th scope="col" className="py-2 text-end">{t('quotation.print.vat')}</th>
            <th scope="col" className="py-2 text-end">{t('quotation.print.amount')}</th>
          </tr>
        </thead>
        <tbody>
          {data.lines.map((line, index) => (
            <tr key={index} className="border-b border-[var(--line)]">
              <td dir="auto" className="py-2 text-start">{line.description}</td>
              <td className="py-2 text-end tabular-nums">{line.quantity}</td>
              <td className="py-2 text-end tabular-nums">{formatMoney(line.unit_price, language, currency)}</td>
              <td className="py-2 text-end tabular-nums">{formatMoney(line.discount, language, currency)}</td>
              <td className="py-2 text-end tabular-nums">{line.vat_rate}%</td>
              <td className="py-2 text-end tabular-nums">{formatMoney(line.line_total, language, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-6 flex flex-wrap justify-end gap-8">
        <div className="w-64 text-sm">
          <div className="flex justify-between"><span>{t('quotation.print.subtotal')}</span><span className="tabular-nums">{formatMoney(data.subtotal, language, currency)}</span></div>
          <div className="flex justify-between"><span>{t('quotation.print.discount')}</span><span className="tabular-nums">− {formatMoney(data.discount, language, currency)}</span></div>
          <div className="flex justify-between"><span>{t('quotation.print.vat')}</span><span className="tabular-nums">{formatMoney(data.vat_amount, language, currency)}</span></div>
          <div className="mt-2 flex justify-between border-t-2 border-[var(--ink)] pt-2 text-base font-bold">
            <span>{t('quotation.print.total')}</span><span className="tabular-nums">{formatMoney(data.total, language, currency)}</span>
          </div>
        </div>
      </div>

      <p className="mt-6 text-xs text-[var(--muted)]">{t('quotation.print.note')}</p>

      {data.terms ? (
        <section className="mt-8 border-t border-[var(--line-strong)] pt-4 text-xs">
          <p className="font-semibold">{t('quotation.print.terms')}</p>
          <p className="whitespace-pre-line">{data.terms}</p>
        </section>
      ) : null}

      {data.company.bank_details ? (
        <section className="mt-4 text-xs">
          <p className="font-semibold">{t('quotation.print.bankDetails')}</p>
          <p className="whitespace-pre-line">{data.company.bank_details}</p>
        </section>
      ) : null}

      <footer className="mt-12 flex flex-wrap items-end justify-between gap-6 border-t border-[var(--line-strong)] pt-6">
        <div className="h-16 w-48 border-b border-[var(--faint)] text-center text-xs text-[var(--faint)]">
          {t('quotation.print.signature')}
        </div>
        <div className="text-xs text-[var(--faint)]">{t('quotation.print.page')}</div>
      </footer>
    </article>
  )
}

export function QuotationPrintPage() {
  const { id = '' } = useParams<{ id: string }>()
  const [params] = useSearchParams()
  const useSnapshot = params.get('snapshot') === '1'
  const { t, language } = useI18n()

  const detailQuery = useQuery({
    queryKey: ['document', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document', { p_id: id })
      if (error) throw error
      return data
    },
    enabled: !useSnapshot,
  })

  const snapshotQuery = useQuery({
    queryKey: ['quotation-snapshot', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document_snapshot', { p_document_id: id })
      if (error) throw error
      return data
    },
    enabled: useSnapshot,
  })

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('*').single()
      if (error) throw error
      return data
    },
  })

  if (detailQuery.isLoading || snapshotQuery.isLoading || settings.isLoading) {
    return <p className="p-8 text-sm text-[var(--faint)]">{t('common.loading')}</p>
  }

  const config = settings.data
  let data: QuotationSnapshot | null = null
  if (useSnapshot) {
    data = snapshotQuery.data ?? null
  } else if (detailQuery.data && config) {
    data = buildQuotationSnapshot(detailQuery.data as DocumentDetail, config as Settings)
  }
  if (!data || !config) return <Alert tone="error">{t('quotation.notFound')}</Alert>

  const logoUrl = config.logo_path
    ? supabase.storage.from('company-assets').getPublicUrl(config.logo_path).data.publicUrl
    : null

  return (
    <div className="min-h-dvh bg-[var(--surface-2)] p-4 bg-[var(--page)]">
      <div className="no-print mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-2">
        <Link to={`/quotations/${id}`} className="text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
          ← {t('quotation.back')}
        </Link>
        <Button onClick={() => window.print()}>{t('invoice.print')}</Button>
      </div>
      <DocumentSheet data={data} language={language} t={t} logoUrl={logoUrl} />
    </div>
  )
}

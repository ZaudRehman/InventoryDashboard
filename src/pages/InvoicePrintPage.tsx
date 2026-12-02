import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { useI18n } from '../lib/i18n'
import {
  DOCUMENT_STATUS_KEY,
  PAYMENT_METHOD_KEY,
  buildZatcaQrPayload,
} from '../lib/invoicing'
import { formatMoney } from '../lib/inventory'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'

export function InvoicePrintPage() {
  const { id = '' } = useParams<{ id: string }>()
  const { t, language } = useI18n()
  const [qr, setQr] = useState<string | null>(null)

  const documentQuery = useQuery({
    queryKey: ['document', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_document', { p_id: id })
      if (error) throw error
      return data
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

  const detail = documentQuery.data
  const doc = detail?.document
  const config = settings.data

  useEffect(() => {
    if (!doc || !config?.zatca_enabled || !config.vat_number || !config.company_name) {
      setQr(null)
      return
    }
    const payload = buildZatcaQrPayload({
      sellerName: config.company_name,
      vatNumber: config.vat_number,
      timestamp: new Date(doc.created_at).toISOString(),
      total: doc.total,
      vatAmount: doc.vat_amount,
    })
    void import('qrcode')
      .then((module) => module.default.toDataURL(payload, { width: 180, margin: 1 }))
      .then(setQr)
      .catch(() => setQr(null))
  }, [doc, config])

  if (documentQuery.isLoading || settings.isLoading) {
    return <p className="p-8 text-sm text-[var(--faint)]">{t('common.loading')}</p>
  }
  if (!detail || !doc) return <Alert tone="error">{t('invoice.notFound')}</Alert>

  const currency = config?.currency ?? 'SAR'
  const showArabic = language === 'ar'

  return (
    <div className="min-h-dvh bg-[var(--surface-2)] p-4 bg-[var(--page)]">
      <div className="no-print mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-2">
        <Link to={`/invoices/${id}`} className="text-sm font-medium text-[var(--accent)] hover:underline text-[var(--accent)]">
          ← {t('invoice.back')}
        </Link>
        <Button onClick={() => window.print()}>{t('invoice.print')}</Button>
      </div>

      <article
        dir={showArabic ? 'rtl' : 'ltr'}
        className="mx-auto max-w-[210mm] bg-[var(--surface)] p-10 text-[var(--ink)] shadow-sm"
        style={{ minHeight: '297mm' }}
      >
        <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-[var(--ink)] pb-6">
          <div>
            <h1 className="text-2xl font-bold">
              {showArabic ? (config?.company_name_ar || config?.company_name) : config?.company_name || t('app.name')}
            </h1>
            <p className="mt-1 text-xs whitespace-pre-line">{config?.address}</p>
            {config?.vat_number ? (
              <p dir="ltr" className="mt-1 text-xs">{t('invoice.print.vatNumber')}: {config.vat_number}</p>
            ) : null}
            {config?.commercial_registration ? (
              <p dir="ltr" className="text-xs">CR: {config.commercial_registration}</p>
            ) : null}
          </div>
          <div className="text-end">
            <h2 className="text-xl font-semibold">{t('invoice.printTitle')}</h2>
            <p dir="ltr" className="mt-2 text-sm font-semibold">{doc.number}</p>
            <p className="text-xs">{t(DOCUMENT_STATUS_KEY[doc.status])}</p>
            <p className="text-xs">{t('invoice.print.date')}: {formatDate(doc.issue_date, language)}</p>
            {doc.due_date ? <p className="text-xs">{t('invoice.print.dueDate')}: {formatDate(doc.due_date, language)}</p> : null}
          </div>
        </header>

        <section className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-[var(--line-strong)] p-4">
            <p className="text-xs font-semibold uppercase text-[var(--faint)]">{t('invoice.print.seller')}</p>
            <p className="mt-1 font-semibold">{showArabic ? (config?.company_name_ar || config?.company_name) : config?.company_name}</p>
            <p className="text-xs whitespace-pre-line">{config?.address}</p>
            {config?.vat_number ? <p dir="ltr" className="text-xs">{config.vat_number}</p> : null}
          </div>
          <div className="rounded-lg border border-[var(--line-strong)] p-4">
            <p className="text-xs font-semibold uppercase text-[var(--faint)]">{t('invoice.print.buyer')}</p>
            <p dir="auto" className="mt-1 font-semibold">{showArabic ? (detail.customer.name_ar || detail.customer.name) : detail.customer.name}</p>
            {!showArabic && detail.customer.name_ar ? <p dir="rtl" className="text-xs">{detail.customer.name_ar}</p> : null}
            <p className="text-xs whitespace-pre-line">{detail.customer.address}</p>
            {detail.customer.vat_number ? <p dir="ltr" className="text-xs">{t('invoice.print.vatNumber')}: {detail.customer.vat_number}</p> : null}
            {detail.customer.phone ? <p dir="ltr" className="text-xs">{detail.customer.phone}</p> : null}
          </div>
        </section>

        <table className="mt-8 w-full border-collapse text-sm">
          <thead>
            <tr className="border-b-2 border-[var(--ink)] text-xs font-semibold">
              <th scope="col" className="py-2 text-start">{t('invoice.print.item')}</th>
              <th scope="col" className="py-2 text-end">{t('invoice.print.qty')}</th>
              <th scope="col" className="py-2 text-end">{t('invoice.print.unitPrice')}</th>
              <th scope="col" className="py-2 text-end">{t('invoice.print.discount')}</th>
              <th scope="col" className="py-2 text-end">{t('invoice.print.vat')}</th>
              <th scope="col" className="py-2 text-end">{t('invoice.print.amount')}</th>
            </tr>
          </thead>
          <tbody>
            {detail.lines.map((line) => (
              <tr key={line.id} className="border-b border-[var(--line)]">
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
            <div className="flex justify-between"><span>{t('invoice.print.subtotal')}</span><span className="tabular-nums">{formatMoney(doc.subtotal, language, currency)}</span></div>
            <div className="flex justify-between"><span>{t('invoice.field.discount')}</span><span className="tabular-nums">− {formatMoney(doc.discount, language, currency)}</span></div>
            <div className="flex justify-between"><span>{t('invoice.print.vat')}</span><span className="tabular-nums">{formatMoney(doc.vat_amount, language, currency)}</span></div>
            <div className="mt-2 flex justify-between border-t-2 border-[var(--ink)] pt-2 text-base font-bold">
              <span>{t('invoice.print.totalDue')}</span><span className="tabular-nums">{formatMoney(doc.total, language, currency)}</span>
            </div>
          </div>
        </div>

        {detail.payments.length > 0 ? (
          <p className="mt-4 text-end text-xs text-[var(--muted)]">
            {t('invoice.paidAmount')}: {formatMoney(detail.payments.reduce((sum, entry) => sum + entry.amount, 0), language, currency)}
          </p>
        ) : null}

        {doc.terms ? (
          <section className="mt-10 border-t border-[var(--line-strong)] pt-4 text-xs">
            <p className="font-semibold">{t('invoice.print.terms')}</p>
            <p className="whitespace-pre-line">{doc.terms}</p>
          </section>
        ) : null}

        <footer className="mt-10 flex flex-wrap items-end justify-between gap-6 border-t border-[var(--line-strong)] pt-4">
          <div className="text-xs text-[var(--faint)]">
            <p>{t('invoice.print.thankYou')}</p>
            {doc.notes ? <p className="whitespace-pre-line">{doc.notes}</p> : null}
            {detail.payments.length > 0 ? (
              <p className="mt-1">{detail.payments.map((entry) => t(PAYMENT_METHOD_KEY[entry.method])).join(' · ')}</p>
            ) : null}
          </div>
          {qr ? (
            <div className="text-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qr} alt="ZATCA QR" className="h-32 w-32" />
              <p className="mt-1 text-[10px]">{t('invoice.zatca.enabled')}</p>
            </div>
          ) : null}
        </footer>
      </article>
    </div>
  )
}

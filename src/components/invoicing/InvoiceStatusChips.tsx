import { Badge } from '../ui/Badge'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { DOCUMENT_STATUS_KEY, ZATCA_STATUS_KEY } from '../../lib/invoicing'
import type {
  DeliveryStatus,
  DocumentStatus,
  PaymentStatus,
  ZatcaStatus,
} from '../../types/database'

export const STATUS_TONE = {
  draft: 'neutral',
  issued: 'info',
  paid: 'success',
  part_paid: 'warning',
  void: 'danger',
  sent: 'info',
  accepted: 'success',
  rejected: 'danger',
  expired: 'warning',
  superseded: 'neutral',
  converted: 'success',
} as const

export const PAYMENT_STATUS_KEY: Record<PaymentStatus, TranslationKey> = {
  unpaid: 'invoice.payment.unpaid',
  part_paid: 'invoice.payment.part_paid',
  paid: 'invoice.payment.paid',
  overpaid: 'invoice.payment.overpaid',
  credit_balance: 'invoice.payment.creditBalance',
}

export const DELIVERY_STATUS_KEY: Record<DeliveryStatus, TranslationKey> = {
  not_delivered: 'invoice.delivery.notDelivered',
  partly_delivered: 'invoice.delivery.partly',
  delivered: 'invoice.delivery.delivered',
}

export const PAYMENT_TONE: Record<PaymentStatus, 'warning' | 'success' | 'info' | 'neutral'> = {
  unpaid: 'warning',
  part_paid: 'warning',
  paid: 'success',
  overpaid: 'info',
  credit_balance: 'warning',
}

export const DELIVERY_TONE: Record<DeliveryStatus, 'neutral' | 'warning' | 'success'> = {
  not_delivered: 'neutral',
  partly_delivered: 'warning',
  delivered: 'success',
}

export const ZATCA_TONE: Record<ZatcaStatus, 'neutral' | 'warning' | 'danger' | 'success' | 'info'> = {
  not_applicable: 'neutral',
  pending: 'warning',
  cleared: 'success',
  reported: 'info',
  rejected: 'danger',
  warning: 'warning',
}

export type InvoiceStatusSource = {
  status: DocumentStatus
  delivery_status: DeliveryStatus
  payment_status?: PaymentStatus | null
  zatca_status?: ZatcaStatus | null
}

export function InvoiceStatusChips({ doc, compact = false }: { doc: InvoiceStatusSource; compact?: boolean }) {
  const { t } = useI18n()
  const payment: PaymentStatus = doc.payment_status ?? 'unpaid'
  const zatca: ZatcaStatus = doc.zatca_status ?? 'not_applicable'

  return (
    <div className={compact ? 'flex flex-wrap items-center gap-x-3 gap-y-1' : 'flex flex-wrap items-center gap-x-5 gap-y-2'}>
      <span className="inline-flex items-center gap-1.5">
        <span className="text-[10px] uppercase tracking-[0.1em] text-[var(--faint)]">{t('invoice.track.document')}</span>
        <Badge tone={STATUS_TONE[doc.status]}>{t(DOCUMENT_STATUS_KEY[doc.status] as TranslationKey)}</Badge>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="text-[10px] uppercase tracking-[0.1em] text-[var(--faint)]">{t('invoice.track.payment')}</span>
        <Badge tone={PAYMENT_TONE[payment]}>{t(PAYMENT_STATUS_KEY[payment])}</Badge>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="text-[10px] uppercase tracking-[0.1em] text-[var(--faint)]">{t('invoice.track.delivery')}</span>
        <Badge tone={DELIVERY_TONE[doc.delivery_status]}>{t(DELIVERY_STATUS_KEY[doc.delivery_status])}</Badge>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="text-[10px] uppercase tracking-[0.1em] text-[var(--faint)]">{t('invoice.track.zatca')}</span>
        <Badge tone={ZATCA_TONE[zatca]}>{t(ZATCA_STATUS_KEY[zatca])}</Badge>
      </span>
    </div>
  )
}

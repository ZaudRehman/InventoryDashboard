import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Alert } from '../ui/Alert'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextField } from '../ui/TextField'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useI18n } from '../../lib/i18n'
import { supabase } from '../../lib/supabase'
import type { InvoiceResult } from '../../types/database'

export function DocumentConvertModal({
  open,
  quotationId,
  onClose,
  onConverted,
}: {
  open: boolean
  quotationId: string
  onClose: () => void
  onConverted: (result: InvoiceResult) => void
}) {
  const { t } = useI18n()
  const [number, setNumber] = useState('')
  const [lpoNo, setLpoNo] = useState('')
  const [numberError, setNumberError] = useState<string | null>(null)
  const [lpoError, setLpoError] = useState<string | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [refreshPrices, setRefreshPrices] = useState(false)
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const debouncedNumber = useDebouncedValue(number.trim(), 250)

  const sourceLines = useQuery({
    queryKey: ['convert-lines', quotationId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('document_lines')
        .select('product_id, unit_price')
        .eq('document_id', quotationId)
      if (error) throw error
      return data ?? []
    },
    enabled: open,
  })

  const catalogue = useQuery({
    queryKey: ['convert-catalogue'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_dashboard', {
        p_sort: 'name',
        p_dir: 'asc',
        p_limit: 1000,
        p_offset: 0,
      })
      if (error) throw error
      return data.items
    },
    enabled: open,
  })

  const changedPrices = (sourceLines.data ?? []).filter((line) => {
    const current = catalogue.data?.find((item) => item.id === line.product_id)
    return current && Number(current.unit_price ?? 0) !== Number(line.unit_price)
  }).length
  const debouncedLpo = useDebouncedValue(lpoNo.trim(), 250)

  const convert = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('convert_quotation_to_invoice', {
        p_id: quotationId,
        p_number: number.trim() || undefined,
        p_lpo_no: lpoNo.trim() || undefined,
        p_refresh_prices: refreshPrices,
        p_request_id: requestId,
      })
      if (error) throw error
      return data
    },
  })

  useEffect(() => {
    let cancelled = false
    if (!debouncedNumber) {
      setNumberError(null)
      return
    }
    void supabase
      .rpc('document_number_exists', { p_type: 'invoice', p_number: debouncedNumber })
      .then(({ data, error }) => {
        if (cancelled || error) return
        setNumberError(data ? t('doc.numberUsed', { number: debouncedNumber }) : null)
      })
    return () => {
      cancelled = true
    }
  }, [debouncedNumber, t])

  useEffect(() => {
    let cancelled = false
    if (!debouncedLpo) {
      setLpoError(null)
      return
    }
    void supabase
      .rpc('document_number_exists', { p_type: 'invoice', p_number: debouncedLpo })
      .then(({ data, error }) => {
        if (cancelled || error) return
        setLpoError(data ? t('doc.numberUsed', { number: debouncedLpo }) : null)
      })
    return () => {
      cancelled = true
    }
  }, [debouncedLpo, t])

  function close() {
    setNumber('')
    setLpoNo('')
    setNumberError(null)
    setLpoError(null)
    setServerError(null)
    setRefreshPrices(false)
    setRequestId(crypto.randomUUID())
    onClose()
  }

  async function confirm() {
    setServerError(null)
    const numberCheck = await supabase.rpc('document_number_exists', {
      p_type: 'invoice',
      p_number: number.trim(),
    })
    if (numberCheck.error) {
      setServerError(numberCheck.error.message)
      return
    }
    if (numberCheck.data) {
      setNumberError(t('doc.numberUsed', { number: number.trim() }))
      return
    }

    if (lpoNo.trim()) {
      const lpoCheck = await supabase.rpc('document_number_exists', {
        p_type: 'invoice',
        p_number: lpoNo.trim(),
      })
      if (lpoCheck.error) {
        setServerError(lpoCheck.error.message)
        return
      }
      if (lpoCheck.data) {
        setLpoError(t('doc.numberUsed', { number: lpoNo.trim() }))
        return
      }
    }

    try {
      const result = await convert.mutateAsync()
      onConverted(result)
      close()
    } catch (error) {
      setServerError(error instanceof Error ? error.message : t('toast.actionFailed'))
    }
  }

  const visibleNumberError = numberError

  return (
    <Modal open={open} title={t('quotation.action.convert')} onClose={close}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void confirm()
        }}
        className="flex flex-col gap-4"
      >
        <TextField
          label="doc.number"
          value={number}
          error={visibleNumberError}
          onChange={(event) => {
            setNumber(event.target.value)
            setNumberError(null)
          }}
        />
        <TextField
          label="doc.lpoNo"
          value={lpoNo}
          error={lpoError}
          onChange={(event) => {
            setLpoNo(event.target.value)
            setLpoError(null)
          }}
        />
        <label className="flex items-start gap-2 text-[12px]">
          <input type="checkbox" checked={refreshPrices} onChange={(event) => setRefreshPrices(event.target.checked)} />
          <span>
            <span className="block">{t('quotation.convert.refreshPrices')}</span>
            {refreshPrices && changedPrices > 0 ? (
              <span className="mt-1 block text-[var(--warn)]">{t('quotation.convert.priceChanges', { count: changedPrices })}</span>
            ) : null}
          </span>
        </label>
        {!refreshPrices ? <p className="text-[12px] text-[var(--muted)]">{t('quotation.convert.keepPrices')}</p> : null}
        {serverError ? <Alert tone="error">{serverError}</Alert> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={convert.isPending}>
            {t('quotation.action.convert')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

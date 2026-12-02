import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert } from '../ui/Alert'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { TextField } from '../ui/TextField'
import { useToast } from '../ui/ToastProvider'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { supabase } from '../../lib/supabase'

type Values = {
  company_name: string
  company_name_ar: string
  address: string
  vat_number: string
  commercial_registration: string
  bank_details: string
  terms: string
  vat_rate: string
  currency: string
  quotation_validity_days: string
}

const EMPTY: Values = {
  company_name: '',
  company_name_ar: '',
  address: '',
  vat_number: '',
  commercial_registration: '',
  bank_details: '',
  terms: '',
  vat_rate: '15',
  currency: 'SAR',
  quotation_validity_days: '15',
}

export function CompanySettingsCard() {
  const { t } = useI18n()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const [values, setValues] = useState<Values>(EMPTY)
  const [error, setError] = useState<TranslationKey | null>(null)

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error: queryError } = await supabase.from('settings').select('*').single()
      if (queryError) throw queryError
      return data
    },
  })

  useEffect(() => {
    const data = settings.data
    if (!data) return
    setValues({
      company_name: data.company_name ?? '',
      company_name_ar: data.company_name_ar ?? '',
      address: data.address ?? '',
      vat_number: data.vat_number ?? '',
      commercial_registration: data.commercial_registration ?? '',
      bank_details: data.bank_details ?? '',
      terms: data.terms ?? '',
      vat_rate: String(data.vat_rate),
      currency: data.currency,
      quotation_validity_days: String(data.quotation_validity_days),
    })
  }, [settings.data])

  const save = useMutation({
    mutationFn: async () => {
      const { error: rpcError } = await supabase.rpc('admin_update_settings', {
        p_company_name: values.company_name,
        p_company_name_ar: values.company_name_ar || undefined,
        p_address: values.address || undefined,
        p_vat_number: values.vat_number || undefined,
        p_commercial_registration: values.commercial_registration || undefined,
        p_bank_details: values.bank_details || undefined,
        p_terms: values.terms || undefined,
        p_vat_rate: Number(values.vat_rate),
        p_currency: values.currency,
        p_quotation_validity_days: Number(values.quotation_validity_days),
      })
      if (rpcError) throw rpcError
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
      showToast(t('settings.company.saved'), 'success')
    },
    onError: () => setError('settings.company.failed'),
  })

  const logo = useMutation({
    mutationFn: async (file: File | null) => {
      if (!file) {
        const { error: rpcError } = await supabase.rpc('admin_update_settings', { p_logo_path: '' })
        if (rpcError) throw rpcError
        return
      }
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
        setError('product.photo.invalidType')
        return
      }
      const extension = file.type.split('/')[1] ?? 'png'
      const path = `logo.${extension}`
      const { error: uploadError } = await supabase.storage
        .from('company-assets')
        .upload(path, file, { upsert: true, contentType: file.type })
      if (uploadError) throw uploadError
      const { error: rpcError } = await supabase.rpc('admin_update_settings', { p_logo_path: path })
      if (rpcError) throw rpcError
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
      showToast(t('settings.company.saved'), 'success')
    },
    onError: () => setError('settings.company.failed'),
  })

  function field(key: keyof Values, label: TranslationKey, type = 'text') {
    return (
      <TextField
        label={label}
        type={type}
        value={values[key]}
        onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
      />
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    save.mutate()
  }

  const logoUrl = settings.data?.logo_path
    ? supabase.storage.from('company-assets').getPublicUrl(settings.data.logo_path).data.publicUrl
    : null

  return (
    <Card>
      <h2 className="text-lg font-semibold text-[var(--ink)]">
        {t('settings.company.title')}
      </h2>
      <p className="mt-1 text-sm text-[var(--muted)]">
        {t('settings.company.subtitle')}
      </p>

      {error ? <div className="mt-3"><Alert tone="error">{t(error)}</Alert></div> : null}

      <form onSubmit={submit} noValidate className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {field('company_name', 'settings.company.name')}
        {field('company_name_ar', 'settings.company.nameAr')}
        {field('vat_number', 'settings.company.vatNumber')}
        {field('commercial_registration', 'settings.company.cr')}
        {field('currency', 'settings.company.currency')}
        {field('vat_rate', 'settings.company.vatRate', 'number')}
        {field('quotation_validity_days', 'settings.company.validity', 'number')}
        <div className="sm:col-span-2">{field('address', 'settings.company.address')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('bank_details', 'settings.company.bankDetails')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('terms', 'settings.company.terms')}</div>
        <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-3">
          {logoUrl ? <img src={logoUrl} alt="Logo" className="h-14 w-14 rounded object-contain" /> : null}
          <label className="inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-[var(--line-strong)] px-3 text-sm font-medium border-[var(--line-strong)]">
            {t('settings.company.logoUpload')}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) logo.mutate(file)
              }}
            />
          </label>
          {logoUrl ? (
            <Button variant="ghost" onClick={() => logo.mutate(null)}>{t('settings.company.logoRemove')}</Button>
          ) : null}
          <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
        </div>
      </form>
    </Card>
  )
}

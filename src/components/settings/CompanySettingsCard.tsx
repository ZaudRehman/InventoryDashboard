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
  address_ar: string
  vat_number: string
  commercial_registration: string
  bank_details: string
  terms: string
  vat_rate: string
  currency: string
  quotation_validity_days: string
  landline: string
  mobile: string
  email: string
  website: string
  bank_account_name: string
  bank_name: string
  iban: string
  swift: string
  brand_tagline: string
  watermark_text: string
  watermark_path: string
  whatsapp_payment_line: string
  whatsapp_delivery_line: string
  quantity_decimals: string
  page_border: boolean
  table_min_height: boolean
  arabic_header_digits: boolean
  receiver_signature: boolean
  qr_size_mm: string
  zatca_mode: 'off' | 'optional' | 'mandatory'
  zatca_invoice_type: 'standard' | 'simplified'
  seller_building_number: string
  seller_street: string
  seller_district: string
  seller_city: string
  seller_postal_code: string
  country: string
  tagline_ar: string
  signatory_name: string
  signatory_title: string
  stamp_path: string
}

type TextFieldKey = {
  [K in keyof Values]: Values[K] extends string ? K : never
}[keyof Values]

type BooleanFieldKey = {
  [K in keyof Values]: Values[K] extends boolean ? K : never
}[keyof Values]

const EMPTY: Values = {
  company_name: '',
  company_name_ar: '',
  address: '',
  address_ar: '',
  vat_number: '',
  commercial_registration: '',
  bank_details: '',
  terms: '',
  vat_rate: '15',
  currency: 'SAR',
  quotation_validity_days: '15',
  landline: '',
  mobile: '',
  email: '',
  website: '',
  bank_account_name: '',
  bank_name: '',
  iban: '',
  swift: '',
  brand_tagline: '',
  watermark_text: '',
  watermark_path: '',
  whatsapp_payment_line: '',
  whatsapp_delivery_line: '',
  quantity_decimals: '0',
  page_border: false,
  table_min_height: false,
  arabic_header_digits: false,
  receiver_signature: false,
  qr_size_mm: '28',
  zatca_mode: 'off',
  zatca_invoice_type: 'standard',
  seller_building_number: '',
  seller_street: '',
  seller_district: '',
  seller_city: '',
  seller_postal_code: '',
  country: 'Saudi Arabia',
  tagline_ar: '',
  signatory_name: '',
  signatory_title: '',
  stamp_path: '',
}

function boundedNumber(raw: string, min: number, max: number): number | undefined {
  if (!raw.trim()) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value)) return undefined
  return Math.min(max, Math.max(min, value))
}

export function CompanySettingsCard() {
  const { t } = useI18n()
  const { showToast } = useToast()
  const queryClient = useQueryClient()
  const [values, setValues] = useState<Values>(EMPTY)
  const [error, setError] = useState<TranslationKey | null>(null)
  const [salesmanName, setSalesmanName] = useState('')
  const [salesmanPhone, setSalesmanPhone] = useState('')

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const { data, error: queryError } = await supabase.from('settings').select('*').single()
      if (queryError) throw queryError
      return data
    },
  })

  const salesmen = useQuery({
    queryKey: ['salesmen'],
    queryFn: async () => {
      const { data, error: queryError } = await supabase.from('salesmen').select('*').order('name')
      if (queryError) throw queryError
      return data
    },
  })

  const addSalesman = useMutation({
    mutationFn: async () => {
      const { error: mutationError } = await supabase.rpc('admin_upsert_salesman', {
        p_name: salesmanName,
        p_phone: salesmanPhone || undefined,
      })
      if (mutationError) throw mutationError
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salesmen'] })
      setSalesmanName('')
      setSalesmanPhone('')
      ok('grid.saved')
    },
    onError: fail,
  })

  function fail() {
    setError('settings.company.failed')
  }

  function ok(key: TranslationKey) {
    showToast(t(key), 'success')
  }

  useEffect(() => {
    const data = settings.data
    if (!data) return
    setValues({
      company_name: data.company_name ?? '',
      company_name_ar: data.company_name_ar ?? '',
      address: data.address ?? '',
      address_ar: data.address_ar ?? '',
      vat_number: data.vat_number ?? '',
      commercial_registration: data.commercial_registration ?? '',
      bank_details: data.bank_details ?? '',
      terms: data.terms ?? '',
      vat_rate: String(data.vat_rate),
      currency: data.currency,
      quotation_validity_days: String(data.quotation_validity_days),
      landline: data.landline ?? '',
      mobile: data.mobile ?? '',
      email: data.email ?? '',
      website: data.website ?? '',
      bank_account_name: data.bank_account_name ?? '',
      bank_name: data.bank_name ?? '',
      iban: data.iban ?? '',
      swift: data.swift ?? '',
      brand_tagline: data.brand_tagline ?? '',
      watermark_text: data.watermark_text ?? '',
      watermark_path: data.watermark_path ?? '',
      whatsapp_payment_line: data.whatsapp_payment_line ?? '',
      whatsapp_delivery_line: data.whatsapp_delivery_line ?? '',
      quantity_decimals: String(data.quantity_decimals ?? 0),
      page_border: data.page_border ?? false,
      table_min_height: data.table_min_height ?? false,
      arabic_header_digits: data.arabic_header_digits ?? false,
      receiver_signature: data.receiver_signature ?? false,
      qr_size_mm: String(data.qr_size_mm ?? 28),
      zatca_mode: data.zatca_mode ?? 'off',
      zatca_invoice_type: data.zatca_invoice_type ?? 'standard',
      seller_building_number: data.seller_building_number ?? '',
      seller_street: data.seller_street ?? '',
      seller_district: data.seller_district ?? '',
      seller_city: data.seller_city ?? '',
      seller_postal_code: data.seller_postal_code ?? '',
      country: data.country ?? 'Saudi Arabia',
      tagline_ar: data.tagline_ar ?? '',
      signatory_name: data.signatory_name ?? '',
      signatory_title: data.signatory_title ?? '',
      stamp_path: data.stamp_path ?? '',
    })
  }, [settings.data])

  const save = useMutation({
    mutationFn: async () => {
      const vat = values.vat_number.replace(/\D/g, '')
      if (vat && !/^3\d{13}3$/.test(vat)) {
        setError('settings.validation.vat')
        return
      }
      const cr = values.commercial_registration.replace(/\D/g, '')
      if (cr && !/^\d{10}$/.test(cr)) {
        setError('settings.validation.cr')
        return
      }
      const iban = values.iban.replace(/\s/g, '')
      if (iban && iban.length !== 24) {
        setError('settings.validation.iban')
        return
      }

      const quantityDecimals = boundedNumber(values.quantity_decimals, 0, 3)
      const qrSizeMm = boundedNumber(values.qr_size_mm, 20, 40)
      const { error: rpcError } = await supabase.rpc('admin_update_settings', {
        p_company_name: values.company_name,
        p_company_name_ar: values.company_name_ar || undefined,
        p_address: values.address || undefined,
        p_vat_number: values.vat_number || undefined,
        p_commercial_registration: values.commercial_registration || undefined,
        p_bank_details: values.bank_details || undefined,
        p_terms: values.terms || undefined,
        p_landline: values.landline || undefined,
        p_mobile: values.mobile || undefined,
        p_email: values.email || undefined,
        p_website: values.website || undefined,
        p_bank_account_name: values.bank_account_name || undefined,
        p_bank_name: values.bank_name || undefined,
        p_iban: values.iban || undefined,
        p_swift: values.swift || undefined,
        p_vat_rate: Number(values.vat_rate),
        p_currency: values.currency,
        p_quotation_validity_days: Number(values.quotation_validity_days),
        p_brand_tagline: values.brand_tagline,
        p_watermark_text: values.watermark_text,
        p_watermark_path: values.watermark_path,
        p_whatsapp_payment_line: values.whatsapp_payment_line,
        p_whatsapp_delivery_line: values.whatsapp_delivery_line,
        p_quantity_decimals: quantityDecimals === undefined ? undefined : Math.round(quantityDecimals),
        p_page_border: values.page_border,
        p_table_min_height: values.table_min_height,
        p_arabic_header_digits: values.arabic_header_digits,
        p_receiver_signature: values.receiver_signature,
        p_qr_size_mm: qrSizeMm,
        p_zatca_mode: values.zatca_mode,
        p_zatca_invoice_type: values.zatca_invoice_type,
        p_seller_building_number: values.seller_building_number,
        p_seller_street: values.seller_street,
        p_seller_district: values.seller_district,
        p_seller_city: values.seller_city,
        p_seller_postal_code: values.seller_postal_code,
        p_country: values.country,
        p_tagline_ar: values.tagline_ar || undefined,
        p_signatory_name: values.signatory_name || undefined,
        p_signatory_title: values.signatory_title || undefined,
        p_stamp_path: values.stamp_path,
      })
      if (rpcError) throw rpcError

      const { error: arabicError } = await supabase.rpc('admin_update_company_arabic', {
        p_address_ar: values.address_ar,
      })
      if (arabicError) throw arabicError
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
      const extension = file.type === 'image/jpeg'
        ? 'jpg'
        : file.type === 'image/webp'
          ? 'webp'
          : 'png'
      const path = `logos/${crypto.randomUUID()}.${extension}`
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
    onError: (uploadError: Error) => {
      setError('settings.company.failed')
      showToast(uploadError.message, 'error')
    },
  })

  function field(
    key: TextFieldKey,
    label: TranslationKey,
    type = 'text',
    bounds?: { min?: number; max?: number; step?: number },
  ) {
    return (
      <TextField
        label={label}
        type={type}
        min={bounds?.min}
        max={bounds?.max}
        step={bounds?.step}
        value={values[key]}
        onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
      />
    )
  }

  function checkbox(key: BooleanFieldKey, label: TranslationKey) {
    return (
      <label className="flex min-h-11 items-center gap-2 rounded-sm border border-[var(--line-strong)] px-3 text-sm">
        <input
          type="checkbox"
          checked={values[key]}
          onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.checked }))}
        />
        {t(label)}
      </label>
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    save.mutate()
  }

  const requiredChecks: Array<[boolean, string]> = [
    [Boolean(values.company_name.trim()), t('settings.company.name')],
    [Boolean(values.company_name_ar.trim()), t('settings.company.nameAr')],
    [Boolean(values.vat_number.trim()), t('settings.company.vatNumber')],
    [Boolean(values.seller_street.trim()), t('settings.company.street')],
    [Boolean(values.seller_district.trim()), t('settings.company.district')],
    [Boolean(values.seller_city.trim()), t('settings.company.city')],
    [Boolean(values.landline.trim() || values.mobile.trim()), t('settings.company.landline')],
  ]
  const missingRequired = requiredChecks.filter(([done]) => !done).map(([, label]) => label)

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

      <div className="panel mt-4 p-4">
        <p className="eyebrow">{t('settings.profile.checklist')}</p>
        <p className={`mt-2 text-[13px] ${missingRequired.length ? 'text-[var(--warn)]' : 'text-[var(--ok)]'}`}>
          {missingRequired.length
            ? t('settings.profile.missing', { fields: missingRequired.join(', ') })
            : t('settings.profile.complete')}
        </p>
      </div>

      <form onSubmit={submit} noValidate className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {field('company_name', 'settings.company.name')}
        {field('company_name_ar', 'settings.company.nameAr')}
        {field('vat_number', 'settings.company.vatNumber')}
        {field('commercial_registration', 'settings.company.cr')}
        {field('landline', 'settings.company.landline')}
        {field('mobile', 'settings.company.mobile')}
        {field('email', 'settings.company.email')}
        {field('website', 'settings.company.website')}
        {field('currency', 'settings.company.currency')}
        {field('vat_rate', 'settings.company.vatRate', 'number')}
        {field('quotation_validity_days', 'settings.company.validity', 'number')}
        <div className="sm:col-span-2">{field('address', 'settings.company.address')}</div>
        <div className="sm:col-span-2">{field('address_ar', 'settings.company.addressAr')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('bank_account_name', 'settings.company.bankAccountName')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('bank_name', 'settings.company.bankName')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('iban', 'settings.company.iban')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('swift', 'settings.company.swift')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('bank_details', 'settings.company.bankDetails')}</div>
        <div className="sm:col-span-2 lg:col-span-3">{field('terms', 'settings.company.terms')}</div>
        <div className="sm:col-span-2">{field('brand_tagline', 'settings.company.brandTagline')}</div>
        <div className="sm:col-span-2">{field('tagline_ar', 'settings.company.taglineAr')}</div>
        <div className="sm:col-span-2">{field('watermark_text', 'settings.company.watermarkText')}</div>
        <div className="sm:col-span-2">{field('signatory_name', 'settings.company.signatoryName')}</div>
        <div className="sm:col-span-2">{field('signatory_title', 'settings.company.signatoryTitle')}</div>
        <div className="sm:col-span-2">{field('stamp_path', 'settings.company.stampPath')}</div>
        <div className="sm:col-span-2">{field('watermark_path', 'settings.company.watermarkLogo')}</div>
        <div className="sm:col-span-2">{field('whatsapp_payment_line', 'settings.company.whatsappPayment')}</div>
        <div className="sm:col-span-2">{field('whatsapp_delivery_line', 'settings.company.whatsappDelivery')}</div>
        {field('quantity_decimals', 'settings.company.quantityDecimals', 'number', { min: 0, max: 3, step: 1 })}
        {field('qr_size_mm', 'settings.company.qrSize', 'number', { min: 20, max: 40, step: 0.01 })}
        {checkbox('page_border', 'settings.company.pageBorder')}
        {checkbox('table_min_height', 'settings.company.tableMinHeight')}
        {checkbox('arabic_header_digits', 'settings.company.arabicHeaderDigits')}
        {checkbox('receiver_signature', 'settings.company.receiverSignature')}
        <label className="flex flex-col gap-1.5">
          <span className="eyebrow">{t('settings.company.zatcaMode')}</span>
          <select
            value={values.zatca_mode}
            onChange={(event) => setValues((current) => ({
              ...current,
              zatca_mode: event.target.value as Values['zatca_mode'],
            }))}
            className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[14px] text-[var(--ink)]"
          >
            <option value="off">{t('settings.enum.off')}</option>
            <option value="optional">{t('settings.enum.optional')}</option>
            <option value="mandatory">{t('settings.enum.mandatory')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="eyebrow">{t('settings.company.zatcaInvoiceType')}</span>
          <select
            value={values.zatca_invoice_type}
            onChange={(event) => setValues((current) => ({
              ...current,
              zatca_invoice_type: event.target.value as Values['zatca_invoice_type'],
            }))}
            className="min-h-11 rounded-sm border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-[14px] text-[var(--ink)]"
          >
            <option value="standard">{t('settings.enum.standard')}</option>
            <option value="simplified">{t('settings.enum.simplified')}</option>
          </select>
        </label>
        <div className="sm:col-span-2 lg:col-span-3">
          <p className="eyebrow">{t('settings.company.sellerAddress')}</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {field('seller_building_number', 'settings.company.buildingNumber')}
            {field('seller_street', 'settings.company.street')}
            {field('seller_district', 'settings.company.district')}
            {field('seller_city', 'settings.company.city')}
            {field('seller_postal_code', 'settings.company.postalCode')}
            {field('country', 'settings.company.country')}
          </div>
        </div>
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

      <div className="mt-6 border-t border-[var(--line)] pt-5">
        <h3 className="text-base font-semibold">{t('doc.salesmen')}</h3>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <TextField label="doc.salesmanName" value={salesmanName} onChange={(e) => setSalesmanName(e.target.value)} />
          <TextField label="doc.salesmanPhone" value={salesmanPhone} onChange={(e) => setSalesmanPhone(e.target.value)} />
          <Button loading={addSalesman.isPending} disabled={!salesmanName.trim()} onClick={() => addSalesman.mutate()}>
            {t('common.save')}
          </Button>
        </div>
        <ul className="mt-3 divide-y divide-[var(--line)]">
          {(salesmen.data ?? []).map((salesman) => (
            <li key={salesman.id} className="flex justify-between py-2 text-sm">
              <span className="font-medium">{salesman.name}</span>
              <span className="text-[var(--muted)]">{salesman.phone ?? '-'}</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  )
}

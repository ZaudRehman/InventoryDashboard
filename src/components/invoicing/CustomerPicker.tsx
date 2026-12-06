import { useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useI18n } from '../../lib/i18n'
import { supabase } from '../../lib/supabase'
import type { CustomerOption } from '../../types/database'

const NEW_CUSTOMER = '__new_customer__'

export function CustomerPicker({
  value,
  selectedLabel,
  onSelect,
  onNew,
  error = null,
  disabled = false,
}: {
  value: string
  selectedLabel: string
  onSelect: (customer: CustomerOption) => void
  onNew: () => void
  error?: string | null | undefined
  disabled?: boolean
}) {
  const { t } = useI18n()
  const listId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const debounced = useDebouncedValue(query, 200)

  const customers = useQuery({
    queryKey: ['customer-picker', debounced],
    queryFn: async () => {
      const { data, error: rpcError } = await supabase.rpc('get_customers', { p_search: debounced })
      if (rpcError) throw rpcError
      return data
    },
    enabled: open,
  })

  const options = customers.data ?? []

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useEffect(() => setActive(0), [debounced, options.length])

  function choose(index: number) {
    const option = options[index]
    if (option) {
      onSelect(option)
    } else {
      onNew()
    }
    setQuery('')
    setOpen(false)
  }

  return (
    <div className="flex min-w-64 flex-1 flex-col gap-1" ref={wrapperRef}>
      <label htmlFor={`${listId}-input`} className="text-xs font-medium">
        {t('invoice.field.customer')}
      </label>
      <input
        id={`${listId}-input`}
        type="search"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${listId}-error` : undefined}
        autoComplete="off"
        disabled={disabled}
        value={query}
        placeholder={selectedLabel || t('doc.customerSearch')}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value)
          setOpen(true)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setOpen(true)
            setActive((current) => Math.min(current + 1, options.length))
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setActive((current) => Math.max(current - 1, 0))
          } else if (event.key === 'Enter' && open) {
            event.preventDefault()
            choose(active)
          } else if (event.key === 'Escape') {
            setOpen(false)
          }
        }}
        className="min-h-10 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm text-[var(--ink-2)]"
      />
      <input type="hidden" value={value} readOnly />
      {open ? (
        <div
          id={listId}
          role="listbox"
          className="absolute z-40 mt-1 max-h-64 w-[min(28rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] shadow-lg"
        >
          {customers.isLoading ? (
            <p className="p-3 text-sm text-[var(--faint)]">{t('common.loading')}</p>
          ) : options.length === 0 ? (
            <p className="p-3 text-sm text-[var(--faint)]">{t('common.noResults')}</p>
          ) : null}
          {options.map((customer, index) => (
            <button
              key={customer.id}
              type="button"
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(index)}
              className={`flex w-full flex-col items-start gap-0.5 border-b border-[var(--line)] px-3 py-2 text-start text-sm last:border-0 ${
                index === active ? 'bg-[var(--accent-soft)]' : ''
              }`}
            >
              <span className="font-medium text-[var(--ink)]">{customer.name_ar || customer.name}</span>
              {customer.vat_number ? (
                <span dir="ltr" className="text-xs text-[var(--faint)]">{customer.vat_number}</span>
              ) : null}
            </button>
          ))}
          <button
            type="button"
            role="option"
            aria-selected={active === options.length}
            data-customer-option={NEW_CUSTOMER}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActive(options.length)}
            onClick={() => choose(options.length)}
            className={`w-full border-t border-[var(--line-strong)] px-3 py-2 text-start text-sm font-medium text-[var(--accent)] ${
              active === options.length ? 'bg-[var(--accent-soft)]' : ''
            }`}
          >
            {t('doc.newCustomerInline')}
          </button>
        </div>
      ) : null}
      {error ? (
        <p id={`${listId}-error`} className="text-[12px] text-[var(--bad)]">{error}</p>
      ) : null}
    </div>
  )
}

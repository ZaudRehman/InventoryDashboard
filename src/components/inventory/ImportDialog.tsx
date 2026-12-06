import { useEffect, useMemo, useState, type ChangeEvent } from 'react'
import readXlsxFile from 'read-excel-file'
import { Alert } from '../ui/Alert'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import {
  IMPORT_FIELDS,
  guessMapping,
  mapRows,
  parseCsv,
  validateImportRows,
  type ImportFieldKey,
  type ImportMapping,
} from '../../lib/inventory'
import { supabase } from '../../lib/supabase'
import type { ImportResult } from '../../types/database'

async function readFile(file: File): Promise<string[][]> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.csv') || name.endsWith('.txt')) return parseCsv(await file.text())
  const rows = await readXlsxFile(file)
  return rows.map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))))
}

export function ImportDialog({
  open,
  onClose,
  onImported,
}: {
  open: boolean
  onClose: () => void
  onImported: () => void
}) {
  const { t } = useI18n()
  const [fileName, setFileName] = useState('')
  const [headers, setHeaders] = useState<string[]>([])
  const [rawRows, setRawRows] = useState<string[][]>([])
  const [headerRow, setHeaderRow] = useState(1)
  const [preset, setPreset] = useState<'generic' | 'plato'>('generic')
  const [manualMapping, setManualMapping] = useState(false)
  const [mapping, setMapping] = useState<ImportMapping>(guessMapping([]))
  const [updateExisting, setUpdateExisting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)

  useEffect(() => {
    const header = rawRows[headerRow - 1] ?? []
    setHeaders(header)
    if (!manualMapping) setMapping(guessMapping(header))
  }, [rawRows, headerRow, manualMapping])

  function applyPreset(next: 'generic' | 'plato') {
    setPreset(next)
    if (next === 'plato') {
      // Fixed layout of the PLATO STOCK workbook: A brand, B product,
      // G unit price, Z current quantity.
      setManualMapping(true)
      setHeaderRow(3)
      setMapping({
        brand: 0,
        name: 1,
        sku: null,
        name_ar: null,
        category: null,
        quantity: 25,
        unit_price: 6,
        cost_price: null,
        reorder_level: null,
        pieces_per_carton: null,
      })
    } else {
      setManualMapping(false)
      setHeaderRow(1)
    }
  }

  // Recompute whenever the user corrects a mapping or the header row.
  const records = useMemo(
    () => mapRows(rawRows, mapping, headerRow),
    [rawRows, mapping, headerRow],
  )
  const validationErrors = useMemo(() => validateImportRows(records), [records])
  const mappingReady =
    mapping.brand !== null && mapping.name !== null && mapping.quantity !== null

  function close() {
    if (busy) return
    onClose()
    setFileName('')
    setHeaders([])
    setRawRows([])
    setHeaderRow(1)
    setPreset('generic')
    setManualMapping(false)
    setMapping(guessMapping([]))
    setUpdateExisting(false)
    setErrorKey(null)
    setResult(null)
  }

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setErrorKey(null)
    setResult(null)
    try {
      const grid = await readFile(file)
      if (grid.length < 2) {
        setErrorKey('import.error.parse')
        return
      }
      setRawRows(grid)
      setPreset('generic')
      setManualMapping(false)
      setHeaderRow(1)
      setFileName(file.name)
    } catch {
      setErrorKey('import.error.parse')
    }
  }

  async function runImport() {
    if (!fileName) {
      setErrorKey('import.error.noFile')
      return
    }
    if (!mappingReady) {
      setErrorKey('import.error.mapping')
      return
    }
    if (validationErrors.length > 0) {
      setErrorKey('import.error.validation')
      return
    }

    setBusy(true)
    setErrorKey(null)
    try {
      const { data, error } = await supabase.rpc('import_products', {
        p_items: records,
        p_update_existing: updateExisting,
      })
      if (error) {
        setErrorKey('auth.error.generic')
        return
      }
      setResult(data)
      onImported()
    } catch {
      setErrorKey('import.error.parse')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} title={t('import.title')} onClose={close} wide>
      <p className="text-sm text-[var(--muted)]">{t('import.subtitle')}</p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label className="inline-flex min-h-10 cursor-pointer items-center rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--page)] hover:bg-[var(--accent-hover)] focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--accent)]">
          {t('import.selectFile')}
          <input
            type="file"
            accept=".csv,.txt,.xlsx"
            onChange={(event) => void onFileChange(event)}
            className="sr-only"
            disabled={busy}
          />
        </label>
        {fileName ? (
          <span dir="ltr" className="text-sm text-[var(--muted)]">
            {t('import.fileSelected', { name: fileName })}
          </span>
        ) : null}
      </div>

      {errorKey ? (
        <div className="mt-4">
          <Alert tone="error">{t(errorKey)}</Alert>
        </div>
      ) : null}

      {result ? (
        <div className="mt-4 flex flex-col gap-3">
          <Alert tone="success">
            {t('import.result', {
              inserted: result.inserted,
              updated: result.updated,
              skipped: result.skipped,
            })}
          </Alert>
          {result.errors.length > 0 ? (
            <div>
              <p className="text-sm font-semibold text-[var(--ink)]">
                {t('import.errors')}
              </p>
              <ul className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-[var(--line)] border-[var(--line-strong)]">
                {result.errors.map((error, index) => (
                  <li
                    key={`${error.row}-${index}`}
                    className="border-b border-[var(--line)] px-3 py-2 text-xs text-[var(--muted)] last:border-0 border-[var(--line)] text-[var(--muted)]"
                  >
                    #{error.row} {error.name}: {error.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Button onClick={close}>{t('common.close')}</Button>
        </div>
      ) : null}

      {fileName && !result ? (
        <>
          <div className="mt-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h3 className="text-sm font-semibold text-[var(--ink)]">
                {t('import.mapping')}
              </h3>
              <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
                {t('import.headerRow')}
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, rawRows.length)}
                  value={headerRow}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    if (Number.isInteger(value) && value >= 1 && value <= rawRows.length) {
                      setHeaderRow(value)
                    }
                  }}
                  className="h-9 w-16 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm"
                />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
                {t('import.preset')}
                <select
                  value={preset}
                  onChange={(event) => applyPreset(event.target.value as 'generic' | 'plato')}
                  className="h-9 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm"
                >
                  <option value="generic">{t('import.preset.generic')}</option>
                  <option value="plato">{t('import.preset.plato')}</option>
                </select>
              </label>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {IMPORT_FIELDS.map((field: ImportFieldKey) => (
                <label key={field} className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-[var(--muted)]">
                    {t(`import.field.${field}`)}
                  </span>
                  <select
                    value={mapping[field] ?? ''}
                    onChange={(event) => {
                      setManualMapping(true)
                      setMapping((current) => ({
                        ...current,
                        [field]: event.target.value === '' ? null : Number(event.target.value),
                      }))
                    }}
                    disabled={busy}
                    className="min-h-9 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
                  >
                    <option value="">-</option>
                    {headers.map((header, index) => (
                      <option key={`${header}-${index}`} value={index}>
                        {header || `#${index + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>

          <div className="mt-6">
            <h3 className="text-sm font-semibold text-[var(--ink)]">
              {t('import.preview')} · {t('import.rows', { count: records.length })}
            </h3>
            <div className="mt-2 overflow-x-auto rounded-lg border border-[var(--line)] border-[var(--line-strong)]">
              <table className="min-w-[32rem] text-xs">
                <thead className="bg-[var(--surface-2)]">
                  <tr>
                    <th scope="col" className="px-2 py-2 text-start">#</th>
                    <th scope="col" className="px-2 py-2 text-start">{t('import.field.brand')}</th>
                    <th scope="col" className="px-2 py-2 text-start">{t('import.field.name')}</th>
                    <th scope="col" className="px-2 py-2 text-start">{t('import.field.quantity')}</th>
                    <th scope="col" className="px-2 py-2 text-start">{t('import.field.unit_price')}</th>
                  </tr>
                </thead>
                <tbody>
                  {records.slice(0, 8).map((record, index) => (
                    <tr key={index} className="border-t border-[var(--line)]">
                      <td className="px-2 py-1.5 text-[var(--faint)]">{index + 1}</td>
                      <td className="px-2 py-1.5">{record.brand}</td>
                      <td className="px-2 py-1.5">{record.name}</td>
                      <td className="px-2 py-1.5">{record.quantity}</td>
                      <td className="px-2 py-1.5">{record.unit_price}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {records.length === 0 ? (
              <p className="mt-3 text-xs font-medium text-[var(--warn)]">
                {t('import.error.noRows')}
              </p>
            ) : null}

            {validationErrors.length > 0 ? (
              <div className="mt-3">
                <p className="text-sm font-semibold text-[var(--bad)]">
                  {t('import.errors')}
                </p>
                <ul className="mt-1 max-h-28 overflow-y-auto text-xs text-[var(--bad)]">
                  {validationErrors.slice(0, 20).map((error, index) => (
                    <li key={`${error.row}-${index}`}>
                      #{error.row}: {t(error.messageKey)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="mt-3 text-xs text-[var(--ok)]">
                {t('import.noErrors')}
              </p>
            )}
          </div>

          <fieldset className="mt-5">
            <legend className="sr-only">{t('common.actions')}</legend>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm text-[var(--ink-2)]">
                <input
                  type="radio"
                  name="duplicate-policy"
                  checked={!updateExisting}
                  onChange={() => setUpdateExisting(false)}
                  disabled={busy}
                />
                {t('import.skipDuplicates')}
              </label>
              <label className="flex items-center gap-2 text-sm text-[var(--ink-2)]">
                <input
                  type="radio"
                  name="duplicate-policy"
                  checked={updateExisting}
                  onChange={() => setUpdateExisting(true)}
                  disabled={busy}
                />
                {t('import.updateDuplicates')}
              </label>
            </div>
          </fieldset>

          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" onClick={close} disabled={busy}>
              {t('import.cancel')}
            </Button>
            <Button
              onClick={() => void runImport()}
              loading={busy}
              disabled={records.length === 0 || !mappingReady || validationErrors.length > 0}
            >
              {t('import.import', { count: records.length })}
            </Button>
          </div>
        </>
      ) : null}
    </Modal>
  )
}

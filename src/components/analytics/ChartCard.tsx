import { useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { useI18n, type TranslationKey } from '../../lib/i18n'
import { downloadCsv, toCsv } from '../../lib/inventory'

export interface ChartColumn<T> {
  key: string
  label: TranslationKey
  value: (row: T) => string | number
}

export function ChartCard<T>({
  title,
  rows,
  columns,
  filename,
  children,
}: {
  title: TranslationKey
  rows: T[]
  columns: ChartColumn<T>[]
  filename: string
  children: ReactNode
}) {
  const { t } = useI18n()
  const [showTable, setShowTable] = useState(false)

  function download() {
    const header = columns.map((column) => t(column.label))
    const body = rows.map((row) => columns.map((column) => column.value(row)))
    downloadCsv(filename, toCsv([header, ...body]))
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-[var(--ink)]">{t(title)}</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => setShowTable((value) => !value)}>
            {t(showTable ? 'analytics.table.hide' : 'analytics.table.show')}
          </Button>
          <Button variant="ghost" onClick={download} disabled={rows.length === 0}>
            {t('analytics.table.download')}
          </Button>
        </div>
      </div>

      {showTable ? (
        <div className="mt-4 max-h-80 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
              <tr>
                {columns.map((column) => (
                  <th key={column.key} scope="col" className="px-3 py-2 text-start">
                    {t(column.label)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="border-t border-[var(--line)]">
                  {columns.map((column) => (
                    <td key={column.key} className="px-3 py-2 tabular-nums">
                      {column.value(row)}
                    </td>
                  ))}
                </tr>
              ))}
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="px-3 py-6 text-center text-[var(--faint)]">
                    {t('analytics.empty')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-4 h-64">{children}</div>
      )}
    </Card>
  )
}

import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Bar, Doughnut, Line } from 'react-chartjs-2'
import { Alert } from '../components/ui/Alert'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { ChartCard, type ChartColumn } from '../components/analytics/ChartCard'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { baseOptions, chartPalette } from '../lib/charts'
import { downloadCsv, formatMoney, toCsv } from '../lib/inventory'
import { useTheme } from '../lib/theme'
import { supabase } from '../lib/supabase'
import type { AnalyticsMover, AnalyticsResponse } from '../types/database'

type MoverRow = AnalyticsMover
type DeadRow = AnalyticsResponse['deadStock']['items'][number]

export function AnalyticsPage() {
  const { t, language } = useI18n()
  const { theme } = useTheme()
  const dark = theme === 'dark'
  const options = baseOptions(dark)
  const palette = chartPalette(dark)

  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [brand, setBrand] = useState('')
  const [category, setCategory] = useState('')
  const [period, setPeriod] = useState<'day' | 'month'>('month')
  const [deadDays, setDeadDays] = useState('90')

  const analytics = useQuery({
    queryKey: ['analytics', from, to, brand, category, period, deadDays],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics', {
        p_from: from || null,
        p_to: to || null,
        p_brand: brand || null,
        p_category: category || null,
        p_period: period,
        p_dead_days: Number(deadDays) || 90,
      })
      if (error) throw error
      return data
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

  const brands = useQuery({
    queryKey: ['inventory-brands'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_inventory_brands')
      if (error) throw error
      return data
    },
  })

  const categories = useQuery({
    queryKey: ['analytics-categories'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_analytics_categories')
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

  const data = analytics.data
  const currency = settings.data?.currency ?? 'SAR'

  function money(value: number): string {
    return formatMoney(value, language, currency)
  }

  const brandColumns: ChartColumn<{ brand: string; pieces: number; value: number }>[] = [
    { key: 'brand', label: 'analytics.col.brand', value: (row) => row.brand },
    { key: 'pieces', label: 'analytics.col.pieces', value: (row) => row.pieces },
    { key: 'value', label: 'analytics.col.value', value: (row) => money(row.value) },
  ]

  const brandValueColumns: ChartColumn<{ brand: string; value: number }>[] = [
    { key: 'brand', label: 'analytics.col.brand', value: (row) => row.brand },
    { key: 'value', label: 'analytics.col.value', value: (row) => money(row.value) },
  ]

  const productColumns: ChartColumn<AnalyticsResponse['topProducts'][number]>[] = [
    { key: 'name', label: 'analytics.col.product', value: (row) => row.name },
    { key: 'brand', label: 'analytics.col.brand', value: (row) => row.brand },
    { key: 'pieces', label: 'analytics.col.pieces', value: (row) => row.pieces },
    { key: 'value', label: 'analytics.col.value', value: (row) => money(row.value) },
  ]

  const movementColumns: ChartColumn<AnalyticsResponse['movementsPerPeriod'][number]>[] = [
    { key: 'period', label: 'analytics.col.period', value: (row) => row.period },
    { key: 'incoming', label: 'analytics.col.incoming', value: (row) => row.incoming },
    { key: 'outgoing', label: 'analytics.col.outgoing', value: (row) => row.outgoing },
    { key: 'net', label: 'analytics.col.net', value: (row) => row.net },
  ]

  const monthColumns: ChartColumn<{ month: string; value: number }>[] = [
    { key: 'month', label: 'analytics.col.month', value: (row) => row.month },
    { key: 'value', label: 'analytics.col.value', value: (row) => money(row.value) },
  ]

  const invoiceColumns: ChartColumn<AnalyticsResponse['invoicesPerMonth'][number]>[] = [
    { key: 'month', label: 'analytics.col.month', value: (row) => row.month },
    { key: 'count', label: 'analytics.col.count', value: (row) => row.count },
  ]

  const moverColumns: ChartColumn<MoverRow>[] = [
    { key: 'name', label: 'analytics.col.name', value: (row) => row.name },
    { key: 'brand', label: 'analytics.col.brand', value: (row) => row.brand },
    { key: 'units', label: 'analytics.col.units', value: (row) => row.units },
    { key: 'revenue', label: 'analytics.col.revenue', value: (row) => money(row.revenue) },
  ]

  const customerColumns: ChartColumn<AnalyticsResponse['topCustomers'][number]>[] = [
    { key: 'name', label: 'analytics.col.customer', value: (row) => row.name },
    { key: 'value', label: 'analytics.col.value', value: (row) => money(row.value) },
  ]

  const deadColumns: ChartColumn<DeadRow>[] = [
    { key: 'name', label: 'analytics.col.product', value: (row) => row.name },
    { key: 'brand', label: 'analytics.col.brand', value: (row) => row.brand },
    { key: 'quantity', label: 'analytics.col.quantity', value: (row) => row.quantity },
    { key: 'value', label: 'analytics.col.value', value: (row) => money(row.value) },
  ]

  function clearFilters() {
    setFrom('')
    setTo('')
    setBrand('')
    setCategory('')
    setPeriod('month')
    setDeadDays('90')
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold text-[var(--ink)]">{t('analytics.title')}</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">{t('analytics.subtitle')}</p>
      </div>

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('analytics.filter.from')}</span>
            <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('analytics.filter.to')}</span>
            <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('analytics.filter.brand')}</span>
            <select value={brand} onChange={(event) => setBrand(event.target.value)} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]">
              <option value="">{t('analytics.filter.allBrands')}</option>
              {brands.data?.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('analytics.filter.category')}</span>
            <select value={category} onChange={(event) => setCategory(event.target.value)} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]">
              <option value="">{t('analytics.filter.allCategories')}</option>
              {categories.data?.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('analytics.filter.period')}</span>
            <select value={period} onChange={(event) => setPeriod(event.target.value as 'day' | 'month')} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]">
              <option value="month">{t('analytics.filter.month')}</option>
              <option value="day">{t('analytics.filter.day')}</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">{t('analytics.filter.deadDays')}</span>
            <input type="number" min={1} max={3650} value={deadDays} onChange={(event) => setDeadDays(event.target.value)} className="min-h-10 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]" />
          </label>
          <div className="flex items-end"><Button variant="ghost" onClick={clearFilters}>{t('analytics.filter.clear')}</Button></div>
        </div>
      </Card>

      {analytics.isError ? <Alert tone="error">{t('auth.error.generic')}</Alert> : null}

      {data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {([
              ['analytics.tile.products', String(data.totals.products)],
              ['analytics.tile.pieces', String(data.totals.pieces)],
              ['analytics.tile.value', money(data.totals.value)],
              ['analytics.tile.out', String(data.stockHealth.out)],
              ['analytics.tile.low', String(data.stockHealth.low)],
            ] as Array<[TranslationKey, string]>).map(([label, value]) => (
              <div key={label} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 border-[var(--line)] bg-[var(--surface)]">
                <p className="text-xs font-semibold text-[var(--faint)]">{t(label)}</p>
                <p className="mt-1 text-xl font-bold tabular-nums text-[var(--ink)]">{value}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <ChartCard title="analytics.chart.piecesByBrand" rows={data.piecesByBrand} columns={brandColumns} filename="analytics-pieces-by-brand.csv">
              <Bar
                options={options}
                data={{
                  labels: data.piecesByBrand.map((row) => row.brand),
                  datasets: [
                    {
                      label: t('analytics.col.pieces'),
                      data: data.piecesByBrand.map((row) => row.pieces),
                      backgroundColor: palette.series[0],
                    },
                  ],
                }}
              />
            </ChartCard>

            <ChartCard title="analytics.chart.valueByBrand" rows={data.valueByBrand} columns={brandValueColumns} filename="analytics-value-by-brand.csv">
              <Bar
                options={options}
                data={{
                  labels: data.valueByBrand.map((row) => row.brand),
                  datasets: [
                    {
                      label: t('analytics.col.value'),
                      data: data.valueByBrand.map((row) => row.value),
                      backgroundColor: palette.series[1],
                    },
                  ],
                }}
              />
            </ChartCard>

            <ChartCard title="analytics.chart.topProducts" rows={data.topProducts} columns={productColumns} filename="analytics-top-products.csv">
              <Bar
                options={{ ...options, indexAxis: 'y' as const }}
                data={{
                  labels: data.topProducts.map((row) => row.name),
                  datasets: [
                    {
                      label: t('analytics.col.value'),
                      data: data.topProducts.map((row) => row.value),
                      backgroundColor: palette.series[2],
                    },
                  ],
                }}
              />
            </ChartCard>

            <Card>
              <h2 className="text-base font-semibold text-[var(--ink)]">
                {t('analytics.chart.stockHealth')}
              </h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div className="h-56">
                  <Doughnut
                    options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: palette.text } } } }}
                    data={{
                      labels: [
                        `${t('dashboard.status.out')}: ${data.stockHealth.out}`,
                        `${t('dashboard.status.low')}: ${data.stockHealth.low}`,
                        `${t('dashboard.status.ok')}: ${data.stockHealth.ok}`,
                      ],
                      datasets: [
                        {
                          data: [data.stockHealth.out, data.stockHealth.low, data.stockHealth.ok],
                          backgroundColor: [palette.series[4], palette.series[1], palette.series[2]],
                        },
                      ],
                    }}
                  />
                </div>
                <ul className="space-y-2 text-sm">
                  <li className="flex justify-between"><span>{t('analytics.tile.out')}</span><span className="font-semibold tabular-nums">{data.stockHealth.out}</span></li>
                  <li className="flex justify-between"><span>{t('analytics.tile.low')}</span><span className="font-semibold tabular-nums">{data.stockHealth.low}</span></li>
                  <li className="flex justify-between"><span>{t('analytics.tile.ok')}</span><span className="font-semibold tabular-nums">{data.stockHealth.ok}</span></li>
                  <li className="flex justify-between"><span>{t('dashboard.tiles.noPrice')}</span><span className="font-semibold tabular-nums">{data.stockHealth.noPrice}</span></li>
                </ul>
              </div>
            </Card>

            <ChartCard title="analytics.chart.movements" rows={data.movementsPerPeriod} columns={movementColumns} filename="analytics-movements.csv">
              <Bar
                options={options}
                data={{
                  labels: data.movementsPerPeriod.map((row) => row.period),
                  datasets: [
                    { label: t('analytics.series.in'), data: data.movementsPerPeriod.map((row) => row.incoming), backgroundColor: palette.series[2] },
                    { label: t('analytics.series.out'), data: data.movementsPerPeriod.map((row) => row.outgoing), backgroundColor: palette.series[4] },
                    { label: t('analytics.series.net'), data: data.movementsPerPeriod.map((row) => row.net), backgroundColor: palette.series[0] },
                  ],
                }}
              />
            </ChartCard>

            <ChartCard title="analytics.chart.salesPerMonth" rows={data.salesPerMonth} columns={monthColumns} filename="analytics-sales-per-month.csv">
              <Line
                options={options}
                data={{
                  labels: data.salesPerMonth.map((row) => row.month),
                  datasets: [
                    {
                      label: t('analytics.series.sales'),
                      data: data.salesPerMonth.map((row) => row.value),
                      borderColor: palette.series[0],
                      backgroundColor: palette.series[0],
                      fill: false,
                      tension: 0.25,
                    },
                  ],
                }}
              />
            </ChartCard>

            <ChartCard title="analytics.chart.invoicesPerMonth" rows={data.invoicesPerMonth} columns={invoiceColumns} filename="analytics-invoices-per-month.csv">
              <Bar
                options={options}
                data={{
                  labels: data.invoicesPerMonth.map((row) => row.month),
                  datasets: [
                    {
                      label: t('analytics.series.invoices'),
                      data: data.invoicesPerMonth.map((row) => row.count),
                      backgroundColor: palette.series[3],
                    },
                  ],
                }}
              />
            </ChartCard>

            <ChartCard title="analytics.chart.topCustomers" rows={data.topCustomers} columns={customerColumns} filename="analytics-top-customers.csv">
              <Bar
                options={{ ...options, indexAxis: 'y' as const }}
                data={{
                  labels: data.topCustomers.map((row) => row.name),
                  datasets: [
                    {
                      label: t('analytics.col.value'),
                      data: data.topCustomers.map((row) => row.value),
                      backgroundColor: palette.series[5],
                    },
                  ],
                }}
              />
            </ChartCard>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <ChartCard title="analytics.chart.fastMovers" rows={data.fastSlowMovers.fast} columns={moverColumns} filename="analytics-fast-movers.csv">
              <Bar
                options={{ ...options, indexAxis: 'y' as const }}
                data={{
                  labels: data.fastSlowMovers.fast.map((row) => row.name),
                  datasets: [
                    { label: t('analytics.col.units'), data: data.fastSlowMovers.fast.map((row) => row.units), backgroundColor: palette.series[2] },
                  ],
                }}
              />
            </ChartCard>

            <ChartCard title="analytics.chart.slowMovers" rows={data.fastSlowMovers.slow} columns={moverColumns} filename="analytics-slow-movers.csv">
              <Bar
                options={{ ...options, indexAxis: 'y' as const }}
                data={{
                  labels: data.fastSlowMovers.slow.map((row) => row.name),
                  datasets: [
                    { label: t('analytics.col.units'), data: data.fastSlowMovers.slow.map((row) => row.units), backgroundColor: palette.series[1] },
                  ],
                }}
              />
            </ChartCard>
          </div>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  {t('analytics.chart.deadStock')}
                </h2>
                <p className="text-xs text-[var(--faint)]">
                  {t('analytics.deadStock.count', { count: data.deadStock.count })} · {t('analytics.deadStock.note')}
                </p>
              </div>
              <Button
                variant="ghost"
                onClick={() => {
                  const header = deadColumns.map((column) => t(column.label))
                  const rows = data.deadStock.items.map((row) => deadColumns.map((column) => column.value(row)))
                  downloadCsv('analytics-dead-stock.csv', toCsv([header, ...rows]))
                }}
                disabled={data.deadStock.items.length === 0}
              >
                {t('analytics.table.download')}
              </Button>
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-[var(--surface-2)] text-xs font-semibold text-[var(--muted)] bg-[var(--surface-2)] text-[var(--muted)]">
                  <tr>
                    {deadColumns.map((column) => (
                      <th key={column.key} scope="col" className="px-3 py-2 text-start">{t(column.label)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.deadStock.items.map((row) => (
                    <tr key={row.id} className="border-t border-[var(--line)]">
                      {deadColumns.map((column) => (
                        <td key={column.key} className="px-3 py-2 tabular-nums">{column.value(row)}</td>
                      ))}
                    </tr>
                  ))}
                  {data.deadStock.items.length === 0 ? (
                    <tr><td colSpan={deadColumns.length} className="px-3 py-6 text-center text-[var(--faint)]">{t('analytics.empty')}</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      ) : (
        <p className="text-sm text-[var(--faint)]">{analytics.isLoading ? t('common.loading') : t('analytics.empty')}</p>
      )}
    </div>
  )
}

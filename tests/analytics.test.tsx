import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../src/components/ui/ToastProvider'
import { I18nProvider } from '../src/lib/i18n'
import { ThemeProvider } from '../src/lib/theme'
import { AnalyticsPage } from '../src/pages/AnalyticsPage'
import type { AnalyticsResponse } from '../src/types/database'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))

// jsdom has no canvas implementation; charts are exercised via their data
// tables and CSV in unit tests, not by rendering pixels.
vi.mock('react-chartjs-2', () => {
  const Stub = () => null
  return { Bar: Stub, Line: Stub, Doughnut: Stub }
})

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc,
    from: () => ({
      select: () => ({ single: async () => ({ data: { currency: 'SAR' }, error: null }) }),
    }),
  },
}))

const analytics: AnalyticsResponse = {
  filters: { from: '2000-01-01', to: '2026-12-01', brand: null, category: null, period: 'month', deadDays: 90 },
  piecesByBrand: [{ brand: 'PLATO', pieces: 12, value: 300 }],
  valueByBrand: [{ brand: 'PLATO', value: 300 }],
  topProducts: [{ id: 'p1', name: 'Panel light', brand: 'PLATO', value: 200, pieces: 4 }],
  stockHealth: { out: 1, low: 2, ok: 7, noPrice: 1 },
  movementsPerPeriod: [{ period: '2026-12', incoming: 10, outgoing: -3, net: 7 }],
  salesPerMonth: [{ month: '2026-12', value: 230 }],
  invoicesPerMonth: [{ month: '2026-12', count: 2 }],
  topCustomers: [{ id: 'c1', name: 'Acme', value: 230 }],
  fastSlowMovers: {
    fast: [{ id: 'p1', name: 'Panel light', brand: 'PLATO', units: 4, revenue: 230 }],
    slow: [{ id: 'p2', name: 'Lamp', brand: 'OS', units: 1, revenue: 20 }],
  },
  deadStock: { count: 1, items: [{ id: 'p3', name: 'Old stock', brand: 'LP', quantity: 5, value: 50 }] },
  totals: { products: 10, pieces: 12, value: 300 },
}

function renderAnalytics() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <I18nProvider>
            <ToastProvider>
              <AnalyticsPage />
            </ToastProvider>
          </I18nProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('AnalyticsPage', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockImplementation((name: string) => {
      if (name === 'get_analytics') return Promise.resolve({ data: analytics, error: null })
      if (name === 'get_inventory_brands') return Promise.resolve({ data: ['PLATO'], error: null })
      if (name === 'get_analytics_categories') return Promise.resolve({ data: ['Lighting'], error: null })
      return Promise.resolve({ data: null, error: null })
    })
  })

  it('renders database totals and exposes a table view for a chart', async () => {
    const user = userEvent.setup()
    renderAnalytics()

    expect(await screen.findByText('PLATO')).toBeInTheDocument()
    expect(screen.getByText('Analytics')).toBeInTheDocument()
    expect(
      screen.getAllByText((content) => content.replace(/\s/g, ' ').includes('300.00')).length,
    ).toBeGreaterThan(0)

    await user.click(screen.getAllByRole('button', { name: 'Table' })[0]!)
    expect(await screen.findByRole('columnheader', { name: 'Pieces' })).toBeInTheDocument()

    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'get_analytics',
        expect.objectContaining({ p_period: 'month', p_dead_days: 90 }),
      )
    })
  })
})

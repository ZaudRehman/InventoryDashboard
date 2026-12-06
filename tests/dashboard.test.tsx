import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../src/components/ui/ToastProvider'
import { I18nProvider } from '../src/lib/i18n'
import { ThemeProvider } from '../src/lib/theme'
import { DashboardPage } from '../src/pages/DashboardPage'
import type { Role } from '../src/lib/auth/permissions'
import type { DashboardResponse } from '../src/types/database'

const { state, rpc } = vi.hoisted(() => ({
  state: { value: { status: 'active', role: 'admin' as Role | null } },
  rpc: vi.fn(),
}))

vi.mock('../src/hooks/useAuth', () => ({ useAuth: () => state.value }))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc,
    from: () => ({
      select: () => ({
        single: async () => ({
          data: { currency: 'SAR', low_stock_threshold: 10 },
          error: null,
        }),
      }),
    }),
  },
}))

const dashboard: DashboardResponse = {
  threshold: 10,
  items: [
    {
      id: 'p1',
      sku: 'PL-1',
      brand: 'PLATO',
      name: 'Panel light 36W',
      name_ar: null,
      category: 'Lighting',
      unit_price: 25.5,
      cost_price: null,
      reorder_level: null,
      pieces_per_carton: null,
      photo_path: null,
      has_photos: false,
      unit: 'PCS',
      custom_fields: {},
      notes: null,
      wattage: null,
      colour_temperature: null,
      supplier: null,
      quantity: 4,
      is_active: true,
      archived_at: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ],
  totals: { products: 1, pieces: 4, value: 102, out: 0, low: 1, noPrice: 0, noPhoto: 0 },
  filtered: { count: 1, pieces: 4, value: 102 },
}

function renderDashboard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <I18nProvider>
            <ToastProvider>
              <DashboardPage />
            </ToastProvider>
          </I18nProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('DashboardPage', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockImplementation((name: string) => {
      if (name === 'get_inventory_dashboard') return Promise.resolve({ data: dashboard, error: null })
      if (name === 'get_inventory_brands') return Promise.resolve({ data: ['PLATO'], error: null })
      return Promise.resolve({ data: null, error: null })
    })
    state.value = { status: 'active', role: 'admin' }
  })

  it('renders totals and products from the database function', async () => {
    renderDashboard()
    expect(await screen.findByText('Panel light 36W')).toBeInTheDocument()
    expect(screen.getByText('Inventory dashboard')).toBeInTheDocument()
    expect(screen.getByText('Low stock')).toBeInTheDocument()
    expect(
      screen.getAllByText((content) => content.replace(/\s/g, ' ').includes('102.00')).length,
    ).toBeGreaterThan(0)
    expect(screen.getAllByText('1').length).toBeGreaterThan(0)

    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'get_inventory_dashboard',
        expect.objectContaining({ p_limit: 50, p_offset: 0, p_sort: 'name' }),
      )
    })
  })

  it('passes filters and pagination to the database function', async () => {
    renderDashboard()
    await screen.findByText('Panel light 36W')

    await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'low')
    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'get_inventory_dashboard',
        expect.objectContaining({ p_status: 'low', p_offset: 0 }),
      )
    })
  })
})

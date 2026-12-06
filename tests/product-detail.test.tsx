import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../src/components/ui/ToastProvider'
import { I18nProvider } from '../src/lib/i18n'
import { ThemeProvider } from '../src/lib/theme'
import { ProductDetailPage } from '../src/pages/ProductDetailPage'
import type { Role } from '../src/lib/auth/permissions'
import type { Product } from '../src/types/database'

const { state, rpc } = vi.hoisted(() => ({
  state: { value: { status: 'active', role: 'admin' as Role | null } },
  rpc: vi.fn(),
}))

const product: Product = {
  id: 'p1',
  sku: 'PL-1',
  brand: 'PLATO',
  name: 'Panel light',
  name_ar: null,
  category: null,
  unit_price: 25,
  cost_price: null,
  reorder_level: null,
  pieces_per_carton: null,
  photo_path: null,
  unit: 'PCS',
  custom_fields: {},
  notes: null,
  wattage: null,
  colour_temperature: null,
  supplier: null,
  quantity: 20,
  is_active: true,
  archived_at: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

vi.mock('../src/hooks/useAuth', () => ({ useAuth: () => state.value }))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc,
    from: (table: string) =>
      table === 'products'
        ? {
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: product, error: null }) }),
            }),
          }
        : { select: () => ({ single: async () => ({ data: { currency: 'SAR', low_stock_threshold: 10 }, error: null }) }) },
    storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
  },
}))

function renderDetail() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <MemoryRouter initialEntries={['/products/p1']}>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <I18nProvider>
            <ToastProvider>
              <Routes>
                <Route path="/products/:id" element={<ProductDetailPage />} />
              </Routes>
            </ToastProvider>
          </I18nProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('ProductDetailPage', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockImplementation((name: string) => {
      if (name === 'get_product_movements') {
        return Promise.resolve({ data: { count: 0, items: [] }, error: null })
      }
      if (name === 'get_product_price_history') return Promise.resolve({ data: [], error: null })
      return Promise.resolve({ data: product, error: null })
    })
    state.value = { status: 'active', role: 'admin' }
  })

  it('records a positive IN movement with the selected reason', async () => {
    const user = userEvent.setup()
    renderDetail()
    await screen.findByText('PLATO: Panel light')

    await user.type(screen.getByLabelText('Quantity'), '5')
    await user.click(screen.getByRole('button', { name: 'Record movement' }))

    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'record_stock_movement',
        expect.objectContaining({ p_change: 5, p_type: 'purchase', p_product_id: 'p1' }),
      )
    })
  })

  it('records a negative OUT movement', async () => {
    const user = userEvent.setup()
    renderDetail()
    await screen.findByText('PLATO: Panel light')

    await user.selectOptions(screen.getByLabelText('Direction'), 'out')
    await user.type(screen.getByLabelText('Quantity'), '3')
    await user.click(screen.getByRole('button', { name: 'Record movement' }))

    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'record_stock_movement',
        expect.objectContaining({ p_change: -3, p_type: 'sale' }),
      )
    })
  })
})

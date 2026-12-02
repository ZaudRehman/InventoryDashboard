import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../src/components/ui/ToastProvider'
import { I18nProvider } from '../src/lib/i18n'
import { ThemeProvider } from '../src/lib/theme'
import { InvoicesPage } from '../src/pages/InvoicesPage'
import type { Role } from '../src/lib/auth/permissions'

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
        single: async () => ({ data: { currency: 'SAR', low_stock_threshold: 10 }, error: null }),
      }),
    }),
  },
}))

function renderInvoices() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <I18nProvider>
            <ToastProvider>
              <InvoicesPage />
            </ToastProvider>
          </I18nProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('InvoicesPage', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockImplementation((name: string) => {
      if (name === 'get_documents') {
        return Promise.resolve({
          data: {
            count: 1,
            items: [{
              id: 'd1',
              type: 'invoice',
              number: 'INV-0001',
              status: 'issued',
              issue_date: '2026-12-01',
              total: 115,
              delivery_status: 'not_delivered',
              customer_name: 'Acme',
              customer_name_ar: '',
            }],
          },
          error: null,
        })
      }
      if (name === 'get_customers') return Promise.resolve({ data: [], error: null })
      return Promise.resolve({ data: null, error: null })
    })
    state.value = { status: 'active', role: 'admin' }
  })

  it('lists invoices from the database function', async () => {
    renderInvoices()
    expect(await screen.findByText('INV-0001')).toBeInTheDocument()
    expect(screen.getAllByText('Issued').length).toBeGreaterThan(0)
    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'get_documents',
        expect.objectContaining({ p_type: 'invoice', p_limit: 50 }),
      )
    })
  })
})

import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../src/components/ui/ToastProvider'
import { I18nProvider } from '../src/lib/i18n'
import { ThemeProvider } from '../src/lib/theme'
import { QuotationsPage } from '../src/pages/QuotationsPage'
import type { Role } from '../src/lib/auth/permissions'

const { state, rpc } = vi.hoisted(() => ({
  state: { value: { status: 'active', role: 'admin' as Role | null } },
  rpc: vi.fn(),
}))

vi.mock('../src/hooks/useAuth', () => ({ useAuth: () => state.value }))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc,
    from: () => ({ select: () => ({ single: async () => ({ data: { currency: 'SAR' }, error: null }) }) }),
  },
}))

function renderQuotations() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <I18nProvider>
            <ToastProvider>
              <QuotationsPage />
            </ToastProvider>
          </I18nProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('QuotationsPage', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockImplementation((name: string) => {
      if (name === 'get_documents') {
        return Promise.resolve({
          data: {
            count: 1,
            totals: { amount: 109.25 },
            items: [{
              id: 'q1',
              type: 'quotation',
              number: 'QT-0001',
              status: 'sent',
              issue_date: '2026-12-01',
              valid_until: '2026-12-16',
              total: 109.25,
              delivery_status: 'not_delivered',
              version: 1,
              parent_document_id: null,
              customer_name: 'Acme',
              customer_name_ar: '',
            }],
          },
          error: null,
        })
      }
      return Promise.resolve({ data: null, error: null })
    })
    state.value = { status: 'active', role: 'admin' }
  })

  it('lists quotations with their version and validity', async () => {
    renderQuotations()
    expect(await screen.findByText('QT-0001')).toBeInTheDocument()
    expect(screen.getAllByText('v1').length).toBeGreaterThan(0)
    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith(
        'get_documents',
        expect.objectContaining({ p_type: 'quotation', p_limit: 50 }),
      )
    })
  })
})

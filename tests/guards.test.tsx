import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { RequireRole } from '../src/components/routing/Guards'
import type { Role } from '../src/lib/auth/permissions'

const { state } = vi.hoisted(() => ({
  state: { value: { status: 'active', role: null as Role | null } },
}))

vi.mock('../src/hooks/useAuth', () => ({
  useAuth: () => state.value,
}))

function renderGuard() {
  return render(
    <MemoryRouter initialEntries={['/users']}>
      <Routes>
        <Route
          path="/users"
          element={
            <RequireRole roles={['admin']}>
              <div>Users page</div>
            </RequireRole>
          }
        />
        <Route path="/access-denied" element={<div>Access denied</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('RequireRole', () => {
  it('allows an admin through', () => {
    state.value = { status: 'active', role: 'admin' }
    renderGuard()
    expect(screen.getByText('Users page')).toBeInTheDocument()
  })

  it('redirects a viewer to access denied', () => {
    state.value = { status: 'active', role: 'viewer' }
    renderGuard()
    expect(screen.getByText('Access denied')).toBeInTheDocument()
    expect(screen.queryByText('Users page')).not.toBeInTheDocument()
  })

  it('does not render protected content before the session is active', () => {
    state.value = { status: 'pending', role: null }
    const { container } = renderGuard()
    expect(container).toBeEmptyDOMElement()
  })
})

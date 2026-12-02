import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../src/lib/i18n'
import { ThemeProvider } from '../src/lib/theme'
import { loginBackoff } from '../src/lib/auth/rateLimit'
import { LoginPage } from '../src/pages/LoginPage'

const { state, signIn } = vi.hoisted(() => ({
  state: { value: { status: 'unauthenticated' as string } },
  signIn: vi.fn(),
}))

vi.mock('../src/hooks/useAuth', () => ({ useAuth: () => state.value }))
vi.mock('../src/lib/supabase', () => ({
  supabase: { auth: { signInWithPassword: signIn } },
}))

function renderLogin() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <ThemeProvider>
        <I18nProvider>
          <LoginPage />
        </I18nProvider>
      </ThemeProvider>
    </MemoryRouter>,
  )
}

describe('LoginPage', () => {
  beforeEach(() => {
    loginBackoff.clear()
    signIn.mockReset()
  })

  it('submits a normalised email and password', async () => {
    signIn.mockResolvedValue({ error: null })
    const user = userEvent.setup()
    renderLogin()

    await user.type(screen.getByLabelText('Email address'), '  User@Example.com  ')
    await user.type(screen.getByLabelText('Password'), 'secure123')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => {
      expect(signIn).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'secure123',
      })
    })
  })

  it('shows a safe message for invalid credentials', async () => {
    signIn.mockResolvedValue({ error: { code: 'invalid_credentials', message: 'bad' } })
    const user = userEvent.setup()
    renderLogin()

    await user.type(screen.getByLabelText('Email address'), 'user@example.com')
    await user.type(screen.getByLabelText('Password'), 'wrong123')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByText('Incorrect email or password.')).toBeInTheDocument()
    expect(screen.queryByText(/bad/)).not.toBeInTheDocument()
  })

  it('blocks invalid input before calling the API', async () => {
    const user = userEvent.setup()
    renderLogin()

    await user.type(screen.getByLabelText('Email address'), 'not-an-email')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByText('Enter a valid email address.')).toBeInTheDocument()
    expect(signIn).not.toHaveBeenCalled()
  })
})

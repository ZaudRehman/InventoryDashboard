import { describe, expect, it } from 'vitest'
import { authErrorKey } from '../src/lib/auth/errors'

describe('authErrorKey', () => {
  it('maps known provider errors to stable translation keys', () => {
    expect(authErrorKey({ code: 'invalid_credentials' })).toBe('auth.error.invalidCredentials')
    expect(authErrorKey({ code: 'email_not_confirmed' })).toBe('auth.error.emailNotConfirmed')
    expect(authErrorKey({ code: 'weak_password' })).toBe('auth.error.weakPassword')
    expect(authErrorKey({ code: 'otp_expired' })).toBe('auth.error.linkExpired')
  })

  it('maps rate limits and permission errors', () => {
    expect(authErrorKey({ status: 429 })).toBe('auth.error.tooManyRequests')
    expect(authErrorKey({ code: '42501', message: 'Not authorized' })).toBe('auth.error.permission')
  })

  it('never exposes raw provider messages', () => {
    const key = authErrorKey({ message: 'Database connection string leaked: postgres://secret' })
    expect(key).toBe('auth.error.generic')
    expect(key).not.toContain('postgres')
  })

  it('handles unknown error shapes', () => {
    expect(authErrorKey(null)).toBe('auth.error.generic')
    expect(authErrorKey('bad')).toBe('auth.error.generic')
  })
})

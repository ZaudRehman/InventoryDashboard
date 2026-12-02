import { describe, expect, it } from 'vitest'
import {
  loginSchema,
  profileNameSchema,
  signUpSchema,
  updatePasswordSchema,
  validate,
} from '../src/lib/auth/validation'

describe('auth validation', () => {
  it('accepts a valid login and normalises whitespace around email', () => {
    const result = validate(loginSchema, { email: '  user@example.com  ', password: 'secret1' })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.data.email).toBe('user@example.com')
  })

  it('reports field-level translation keys', () => {
    const result = validate(loginSchema, { email: 'not-an-email', password: '' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors.email).toBe('validation.emailInvalid')
      expect(result.errors.password).toBe('validation.passwordRequired')
    }
  })

  it('enforces password rules', () => {
    const weak = validate(signUpSchema, {
      fullName: 'Zaud Rehman',
      email: 'user@example.com',
      password: 'abcdefgh',
      confirmPassword: 'abcdefgh',
    })
    expect(weak.ok).toBe(false)
    if (!weak.ok) expect(weak.errors.password).toBe('validation.passwordNumber')

    const strong = validate(signUpSchema, {
      fullName: 'Zaud Rehman',
      email: 'user@example.com',
      password: 'abcdefg1',
      confirmPassword: 'abcdefg1',
    })
    expect(strong.ok).toBe(true)
  })

  it('rejects mismatched confirmation passwords', () => {
    const result = validate(updatePasswordSchema, {
      password: 'abcdefg1',
      confirmPassword: 'abcdefg2',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.confirmPassword).toBe('validation.passwordMismatch')
  })

  it('trims and bounds full names', () => {
    expect(validate(profileNameSchema, { fullName: '  A  ' }).ok).toBe(false)
    expect(validate(profileNameSchema, { fullName: '  Zaud  ' }).ok).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import { nextParam, sanitizeNext } from '../src/lib/auth/redirect'

describe('sanitizeNext', () => {
  it('keeps safe relative paths with query and hash', () => {
    expect(sanitizeNext('/users')).toBe('/users')
    expect(sanitizeNext('/users?tab=audit#list')).toBe('/users?tab=audit#list')
    expect(sanitizeNext('/')).toBe('/')
  })

  it('rejects absolute, protocol-relative and malformed paths', () => {
    expect(sanitizeNext('https://evil.example')).toBe('/')
    expect(sanitizeNext('//evil.example')).toBe('/')
    expect(sanitizeNext('/\\evil.example')).toBe('/')
    expect(sanitizeNext('javascript:alert(1)')).toBe('/')
    expect(sanitizeNext('/ok\u0000evil')).toBe('/')
    expect(sanitizeNext(null)).toBe('/')
    expect(sanitizeNext(undefined)).toBe('/')
  })

  it('reads the next parameter from a search string', () => {
    expect(nextParam('?next=%2Fusers&x=1')).toBe('/users')
    expect(nextParam('?x=1')).toBeNull()
  })
})

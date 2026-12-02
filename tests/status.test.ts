import { describe, expect, it } from 'vitest'
import { profileStatus } from '../src/lib/auth/status'
import type { Profile } from '../src/types/database'

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: 'user-1',
    email: 'user@example.com',
    full_name: null,
    role: 'viewer',
    is_active: false,
    disabled_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

describe('profileStatus', () => {
  it('distinguishes pending from disabled accounts', () => {
    expect(profileStatus(profile())).toBe('pending')
    expect(profileStatus(profile({ disabled_at: '2026-02-01T00:00:00Z' }))).toBe('disabled')
    expect(profileStatus(profile({ is_active: true }))).toBe('active')
  })

  it('treats an active profile with a stale disabled_at as active', () => {
    expect(profileStatus(profile({ is_active: true, disabled_at: '2026-02-01T00:00:00Z' }))).toBe(
      'active',
    )
  })
})

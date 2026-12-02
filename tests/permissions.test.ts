import { describe, expect, it } from 'vitest'
import {
  ALL_PERMISSIONS,
  ROLES,
  canAccessRoute,
  hasPermission,
  permissionsFor,
} from '../src/lib/auth/permissions'

describe('role permissions', () => {
  it('gives admins every permission and nobody else all of them', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(hasPermission('admin', permission)).toBe(true)
    }
    for (const role of ROLES.filter((role) => role !== 'admin')) {
      expect(permissionsFor(role).length).toBeLessThan(ALL_PERMISSIONS.length)
    }
  })

  it('keeps sales and warehouse separated', () => {
    expect(hasPermission('sales', 'documents.create')).toBe(true)
    expect(hasPermission('sales', 'prices.write')).toBe(false)
    expect(hasPermission('sales', 'stock.write')).toBe(false)
    expect(hasPermission('warehouse', 'stock.write')).toBe(true)
    expect(hasPermission('warehouse', 'documents.create')).toBe(false)
  })

  it('gives viewers read-only access', () => {
    expect(hasPermission('viewer', 'products.read')).toBe(true)
    expect(hasPermission('viewer', 'analytics.read')).toBe(true)
    expect(hasPermission('viewer', 'products.write')).toBe(false)
    expect(hasPermission('viewer', 'users.read')).toBe(false)
  })

  it('denies everything to a user with no role', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(hasPermission(null, permission)).toBe(false)
    }
    expect(canAccessRoute(null, '/')).toBe(false)
    expect(canAccessRoute(null, '/users')).toBe(false)
  })

  it('guards routes by permission, including nested paths', () => {
    expect(canAccessRoute('admin', '/users')).toBe(true)
    expect(canAccessRoute('viewer', '/users')).toBe(false)
    expect(canAccessRoute('viewer', '/users/abc')).toBe(false)
    expect(canAccessRoute('sales', '/invoices')).toBe(true)
    expect(canAccessRoute('warehouse', '/invoices')).toBe(false)
    expect(canAccessRoute('viewer', '/')).toBe(true)
    expect(canAccessRoute('viewer', '/does-not-exist')).toBe(true)
  })
})

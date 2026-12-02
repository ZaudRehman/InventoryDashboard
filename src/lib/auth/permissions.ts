export const ROLES = ['admin', 'sales', 'warehouse', 'viewer'] as const
export type Role = (typeof ROLES)[number]

export const ALL_PERMISSIONS = [
  'users.read',
  'users.write',
  'products.read',
  'products.write',
  'prices.write',
  'stock.write',
  'documents.create',
  'documents.view',
  'documents.void',
  'analytics.read',
  'settings.write',
] as const
export type Permission = (typeof ALL_PERMISSIONS)[number]

/** Must stay in step with the RLS policies in 0001_auth_foundation.sql. */
export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  admin: new Set(ALL_PERMISSIONS),
  sales: new Set<Permission>([
    'products.read',
    'documents.create',
    'documents.view',
    'analytics.read',
  ]),
  warehouse: new Set<Permission>([
    'products.read',
    'products.write',
    'stock.write',
    'analytics.read',
  ]),
  viewer: new Set<Permission>(['products.read', 'analytics.read']),
}

export function hasPermission(role: Role | null, permission: Permission): boolean {
  return role !== null && ROLE_PERMISSIONS[role].has(permission)
}

export function permissionsFor(role: Role | null): Permission[] {
  return role === null ? [] : [...ROLE_PERMISSIONS[role]]
}

const ROUTE_PERMISSIONS: ReadonlyArray<{ prefix: string; permission: Permission }> = [
  { prefix: '/users', permission: 'users.read' },
  { prefix: '/settings', permission: 'settings.write' },
  { prefix: '/analytics', permission: 'analytics.read' },
  { prefix: '/products', permission: 'products.read' },
  { prefix: '/invoices', permission: 'documents.view' },
  { prefix: '/quotations', permission: 'documents.view' },
]

export function canAccessRoute(role: Role | null, pathname: string): boolean {
  if (role === null) return false
  const route = ROUTE_PERMISSIONS.find(
    ({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
  return route === undefined || hasPermission(role, route.permission)
}

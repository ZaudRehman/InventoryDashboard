import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { useToast } from '../components/ui/ToastProvider'
import { useAuth } from '../hooks/useAuth'
import { ROLES, type Role } from '../lib/auth/permissions'
import { STATUS_LABEL, STATUS_TONE, profileStatus } from '../lib/auth/status'
import { useI18n, type TranslationKey } from '../lib/i18n'
import { supabase } from '../lib/supabase'
import { formatDate } from '../lib/utils'
import type { AuditEntry, Profile, UserRole } from '../types/database'

interface UpdateArgs {
  id: string
  role?: UserRole
  isActive?: boolean
  disabled?: boolean
}

function roleLabel(role: unknown, t: (key: TranslationKey) => string): string {
  return typeof role === 'string' && ROLES.includes(role as Role)
    ? t(`roles.${role}` as TranslationKey)
    : String(role ?? '—')
}

export function UsersPage() {
  const { t, language } = useI18n()
  const { profile: me } = useAuth()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const [disableTarget, setDisableTarget] = useState<Profile | null>(null)

  const profilesQuery = useQuery({
    queryKey: ['profiles'],
    queryFn: async (): Promise<Profile[]> => {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .order('created_at', { ascending: false })
      if (error) throw error
      return data
    },
  })

  const auditQuery = useQuery({
    queryKey: ['audit-log'],
    queryFn: async (): Promise<AuditEntry[]> => {
      const { data, error } = await supabase
        .from('audit_log')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(25)
      if (error) throw error
      return data
    },
  })

  const update = useMutation({
    mutationFn: async (args: UpdateArgs): Promise<Profile> => {
      const { data, error } = await supabase.rpc('admin_update_profile', {
        p_user_id: args.id,
        ...(args.role !== undefined ? { p_role: args.role } : {}),
        ...(args.isActive !== undefined ? { p_is_active: args.isActive } : {}),
        ...(args.disabled !== undefined ? { p_disabled: args.disabled } : {}),
      })
      if (error) throw error
      return data
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profiles'] })
      void queryClient.invalidateQueries({ queryKey: ['audit-log'] })
    },
  })

  const users = useMemo(() => {
    const term = search.trim().toLowerCase()
    const all = profilesQuery.data ?? []
    if (!term) return all
    return all.filter((user) =>
      `${user.full_name ?? ''} ${user.email}`.toLowerCase().includes(term),
    )
  }, [profilesQuery.data, search])

  function run(args: UpdateArgs, successKey: TranslationKey) {
    update.mutate(args, {
      onSuccess: () => showToast(t(successKey), 'success'),
      onError: () => showToast(t('toast.actionFailed'), 'error'),
    })
  }

  function describeChange(entry: AuditEntry): string {
    const before = entry.old_values ?? {}
    const after = entry.new_values ?? {}
    const parts: string[] = []

    if (before.role !== after.role && (before.role !== undefined || after.role !== undefined)) {
      parts.push(`${roleLabel(before.role, t)} → ${roleLabel(after.role, t)}`)
    }
    if (before.is_active !== after.is_active) {
      const from = before.is_active ? t('status.active') : t('status.pending')
      const to = after.is_active ? t('status.active') : t('status.pending')
      parts.push(`${from} → ${to}`)
    }
    if (before.disabled_at !== after.disabled_at) {
      parts.push(after.disabled_at ? t('status.disabled') : t('status.active'))
    }
    return parts.join(' · ')
  }

  function actorName(userId: string | null): string {
    if (!userId) return t('users.system')
    const actor = profilesQuery.data?.find((user) => user.id === userId)
    return actor?.full_name || actor?.email || t('users.system')
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold text-[var(--ink)]">{t('users.title')}</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">{t('users.subtitle')}</p>
      </div>

      {profilesQuery.isError ? (
        <Alert tone="error">{t('auth.error.permission')}</Alert>
      ) : null}

      <Card className="overflow-hidden">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <label className="flex w-full max-w-sm items-center gap-2">
            <span className="sr-only">{t('common.search')}</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('users.searchPlaceholder')}
              className="min-h-10 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
            />
          </label>
          <Badge tone="info">
            {t('users.activeCount', {
              count: (profilesQuery.data ?? []).filter((user) => profileStatus(user) === 'active').length,
            })}
          </Badge>
        </div>

        {profilesQuery.isLoading ? (
          <p className="py-8 text-center text-sm text-[var(--faint)]">{t('common.loading')}</p>
        ) : users.length === 0 ? (
          <p className="py-8 text-center text-sm text-[var(--faint)]">{t('users.noUsers')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem] border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--line)] text-start text-xs font-semibold text-[var(--faint)] border-[var(--line-strong)] text-[var(--faint)]">
                  <th scope="col" className="px-2 py-2 text-start font-semibold">{t('common.fullName')}</th>
                  <th scope="col" className="px-2 py-2 text-start font-semibold">{t('common.email')}</th>
                  <th scope="col" className="px-2 py-2 text-start font-semibold">{t('common.role')}</th>
                  <th scope="col" className="px-2 py-2 text-start font-semibold">{t('common.status')}</th>
                  <th scope="col" className="px-2 py-2 text-start font-semibold">{t('common.createdAt')}</th>
                  <th scope="col" className="px-2 py-2 text-start font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const status = profileStatus(user)
                  const isSelf = user.id === me?.id
                  return (
                    <tr
                      key={user.id}
                      className="border-b border-[var(--line)] last:border-0 border-[var(--line)]"
                    >
                      <td className="px-2 py-3 font-medium text-[var(--ink)]">
                        {user.full_name || '—'}
                      </td>
                      <td dir="ltr" className="px-2 py-3 text-[var(--muted)]">
                        {user.email}
                      </td>
                      <td className="px-2 py-3">
                        <select
                          value={user.role}
                          aria-label={`${t('common.role')}: ${user.email}`}
                          disabled={isSelf || update.isPending}
                          onChange={(event) =>
                            run(
                              { id: user.id, role: event.target.value as UserRole },
                              'toast.roleUpdated',
                            )
                          }
                          className="min-h-9 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] disabled:opacity-60 border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)]"
                        >
                          {ROLES.map((role) => (
                            <option key={role} value={role}>
                              {t(`roles.${role}` as TranslationKey)}
                            </option>
                          ))}
                        </select>
                        {isSelf ? (
                          <span className="mt-1 block text-xs text-[var(--faint)]">{t('users.selfNote')}</span>
                        ) : null}
                      </td>
                      <td className="px-2 py-3">
                        <Badge tone={STATUS_TONE[status]}>{t(STATUS_LABEL[status])}</Badge>
                      </td>
                      <td className="px-2 py-3 text-[var(--muted)]">
                        {formatDate(user.created_at, language)}
                      </td>
                      <td className="px-2 py-3">
                        <div className="flex flex-wrap gap-2">
                          {status === 'pending' ? (
                            <Button
                              variant="secondary"
                              disabled={update.isPending}
                              onClick={() =>
                                run({ id: user.id, isActive: true }, 'toast.approved')
                              }
                            >
                              {t('users.approve')}
                            </Button>
                          ) : null}
                          {status === 'active' ? (
                            <Button
                              variant="ghost"
                              disabled={isSelf || update.isPending}
                              onClick={() => setDisableTarget(user)}
                            >
                              {t('users.disable')}
                            </Button>
                          ) : null}
                          {status === 'disabled' ? (
                            <Button
                              variant="secondary"
                              disabled={update.isPending}
                              onClick={() =>
                                run({ id: user.id, isActive: true }, 'toast.enabled')
                              }
                            >
                              {t('users.enable')}
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <h2 className="text-lg font-semibold text-[var(--ink)]">
          {t('users.auditTitle')}
        </h2>
        {auditQuery.isLoading ? (
          <p className="mt-4 text-sm text-[var(--faint)]">{t('common.loading')}</p>
        ) : (auditQuery.data ?? []).length === 0 ? (
          <p className="mt-4 text-sm text-[var(--faint)]">{t('users.auditEmpty')}</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
            {(auditQuery.data ?? []).map((entry) => {
              const actionKey: TranslationKey =
                entry.action === 'INSERT'
                  ? 'users.auditInsert'
                  : entry.action === 'DELETE'
                    ? 'users.auditDelete'
                    : 'users.auditUpdate'
              return (
                <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div>
                    <p className="text-sm font-medium text-[var(--ink)]">
                      {t(actionKey)} · {describeChange(entry)}
                    </p>
                    <p className="text-xs text-[var(--faint)]">
                      {t('users.by', { name: actorName(entry.user_id) })} ·{' '}
                      {formatDate(entry.created_at, language, { dateStyle: 'medium', timeStyle: 'short' })}
                    </p>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={disableTarget !== null}
        title={t('users.confirmDisableTitle')}
        confirmLabel={t('users.confirmDisableConfirm')}
        cancelLabel={t('common.cancel')}
        busy={update.isPending}
        danger
        onCancel={() => setDisableTarget(null)}
        onConfirm={() => {
          if (!disableTarget) return
          const id = disableTarget.id
          run({ id, disabled: true }, 'toast.disabled')
          setDisableTarget(null)
        }}
      >
        {t('users.confirmDisableBody', {
          name: disableTarget?.full_name || disableTarget?.email || '',
        })}
      </ConfirmDialog>
    </div>
  )
}

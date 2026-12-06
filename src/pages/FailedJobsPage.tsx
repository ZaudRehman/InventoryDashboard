import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Alert } from '../components/ui/Alert'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { PageHeader } from '../components/layout/PageHeader'
import { Card } from '../components/ui/Card'
import { useToast } from '../components/ui/ToastProvider'
import { useI18n } from '../lib/i18n'
import { supabase } from '../lib/supabase'
import type { Job, JobStatus } from '../types/database'

const TONE: Record<JobStatus, 'warning' | 'danger' | 'neutral' | 'success' | 'info'> = {
  queued: 'info',
  running: 'info',
  done: 'success',
  failed: 'warning',
  dead: 'danger',
}

export function FailedJobsPage() {
  const { t } = useI18n()
  const { showToast } = useToast()
  const queryClient = useQueryClient()

  const jobs = useQuery({
    queryKey: ['failed-jobs'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('jobs')
        .select('*')
        .in('status', ['failed', 'dead'])
        .order('created_at', { ascending: false })
        .limit(100)
      if (error) throw error
      return data as Job[]
    },
  })

  const retry = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc('retry_job', { p_id: id })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['failed-jobs'] })
      showToast(t('jobs.retry'), 'success')
    },
    onError: (error) => showToast(error.message, 'error'),
  })

  return (
    <div className="space-y-8">
      <PageHeader index="04.2" eyebrow="Operations" title={t('jobs.title')} />
      {jobs.isError ? <Alert tone="error">{t('auth.error.permission')}</Alert> : null}
      <Card className="overflow-hidden !p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="bg-[var(--surface-2)] text-xs font-semibold">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">{t('jobs.type')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('invoice.field.number')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('jobs.status')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('jobs.attempts')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('jobs.lastError')}</th>
                <th scope="col" className="px-3 py-2 text-start">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {(jobs.data ?? []).map((job) => (
                <tr key={job.id} className="border-t border-[var(--line)]">
                  <td className="px-3 py-3">{job.job_type}</td>
                  <td className="px-3 py-3">
                    {job.document_id ? (
                      <Link to={`/invoices/${job.document_id}`} className="text-[var(--accent)] hover:underline">{job.document_id.slice(0, 8)}</Link>
                    ) : '-'}
                  </td>
                  <td className="px-3 py-3"><Badge tone={TONE[job.status]}>{job.status}</Badge></td>
                  <td className="px-3 py-3 num">{job.attempts} / {job.max_attempts}</td>
                  <td className="px-3 py-3 text-[12px] text-[var(--muted)]">{job.last_error || '-'}</td>
                  <td className="px-3 py-3">
                    <Button variant="secondary" loading={retry.isPending} onClick={() => retry.mutate(job.id)}>{t('jobs.retry')}</Button>
                  </td>
                </tr>
              ))}
              {(jobs.data ?? []).length === 0 ? (
                <tr><td colSpan={6} className="px-3 py-10 text-center text-[var(--faint)]">{jobs.isLoading ? t('common.loading') : t('common.noResults')}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}

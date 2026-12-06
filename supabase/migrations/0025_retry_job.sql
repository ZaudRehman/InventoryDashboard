-- =============================================================================
-- Admin retry for failed or dead jobs.
-- =============================================================================

begin;

create or replace function public.retry_job(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.jobs
     set status = 'queued', attempts = 0, next_run_at = now(),
         last_error = null, locked_by = null, locked_at = null,
         updated_at = now()
   where id = p_id and status in ('failed', 'dead');
  if not found then raise exception 'Job not available for retry' using errcode = '23514'; end if;
end;
$$;

revoke all on function public.retry_job(uuid) from public;
grant execute on function public.retry_job(uuid) to authenticated;

commit;

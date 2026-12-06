-- =============================================================================
-- Allow the server-side worker to claim and update jobs without giving it an
-- application admin role. Human admin access remains unchanged.
-- =============================================================================

begin;

create or replace function public.is_service_role()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') = 'service_role'
      or current_user = 'service_role'
$$;

create or replace function public.claim_jobs(p_worker text, p_limit integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not (public.is_service_role() or public.has_role('admin'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  with claimed as (
    select j.id
      from public.jobs as j
     where j.status in ('queued', 'failed')
       and j.next_run_at <= now()
     order by j.next_run_at, j.created_at
     for update skip locked
     limit greatest(coalesce(p_limit, 1), 1)
  )
  update public.jobs as j
     set status = 'running',
         locked_by = p_worker,
         locked_at = now(),
         attempts = j.attempts + 1,
         updated_at = now()
    from claimed
   where j.id = claimed.id
  returning jsonb_build_object(
    'id', j.id, 'job_type', j.job_type, 'document_id', j.document_id,
    'payload', j.payload, 'attempts', j.attempts
  ) into v_result;
  return coalesce(v_result, 'null'::jsonb);
end;
$$;

create or replace function public.complete_job(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.is_service_role() or public.has_role('admin'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.jobs
     set status = 'done', completed_at = now(), last_error = null,
         locked_by = null, locked_at = null, updated_at = now()
   where id = p_id;
end;
$$;

create or replace function public.fail_job(p_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.jobs;
  v_delay_minutes integer;
begin
  if not (public.is_service_role() or public.has_role('admin'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into v_job from public.jobs where id = p_id for update;
  if not found then return; end if;

  if v_job.attempts >= v_job.max_attempts then
    update public.jobs
       set status = 'dead', last_error = left(coalesce(p_error, 'Unknown error'), 2000),
           locked_by = null, locked_at = null, updated_at = now()
     where id = p_id;
  else
    v_delay_minutes := case v_job.attempts when 1 then 1 when 2 then 5 when 3 then 30 else 60 end;
    update public.jobs
       set status = 'failed',
           last_error = left(coalesce(p_error, 'Unknown error'), 2000),
           next_run_at = now() + (v_delay_minutes || ' minutes')::interval,
           locked_by = null, locked_at = null, updated_at = now()
     where id = p_id;
  end if;
end;
$$;

create or replace function public.requeue_stuck_jobs(p_minutes integer default 15)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not (public.is_service_role() or public.has_role('admin'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.jobs
     set status = 'failed', next_run_at = now(), locked_by = null, locked_at = null,
         last_error = 'Requeued after worker timeout', updated_at = now()
   where status = 'running'
     and locked_at < now() - (greatest(coalesce(p_minutes, 15), 1) || ' minutes')::interval;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.is_service_role() from public;
grant execute on function public.is_service_role() to service_role, authenticated;

commit;

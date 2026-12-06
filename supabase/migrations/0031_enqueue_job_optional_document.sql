-- Allow system jobs that are not tied to one document.

begin;

create or replace function public.enqueue_job(
  p_job_type text,
  p_document_id uuid default null,
  p_payload jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select j.id into v_id
    from public.jobs as j
   where j.job_type = p_job_type
     and j.document_id is not distinct from p_document_id
     and j.status in ('queued', 'running', 'failed')
   limit 1;
  if found then return v_id; end if;

  insert into public.jobs (job_type, document_id, payload)
  values (p_job_type, p_document_id, coalesce(p_payload, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.enqueue_job(text, uuid, jsonb) from public;
grant execute on function public.enqueue_job(text, uuid, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;

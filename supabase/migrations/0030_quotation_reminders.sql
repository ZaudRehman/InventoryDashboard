-- =============================================================================
-- In-app notifications for quotation follow-up reminders.
-- =============================================================================

begin;

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  body text not null,
  document_id uuid references public.documents (id) on delete cascade,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_idx
  on public.notifications (user_id, created_at desc)
  where read_at is null;

alter table public.notifications enable row level security;
drop policy if exists "notifications_read_own" on public.notifications;
create policy "notifications_read_own"
  on public.notifications for select to authenticated
  using (user_id = auth.uid());

grant select on public.notifications to authenticated;
grant all on public.notifications to service_role;

create or replace function public.create_notification(
  p_user_id uuid,
  p_title text,
  p_body text,
  p_document_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not public.is_service_role() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  insert into public.notifications (user_id, title, body, document_id)
  values (p_user_id, p_title, p_body, p_document_id)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.create_notification(uuid, text, text, uuid) from public;
grant execute on function public.create_notification(uuid, text, text, uuid) to service_role;

commit;

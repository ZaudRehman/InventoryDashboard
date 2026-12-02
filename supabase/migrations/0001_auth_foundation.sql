-- =============================================================================
-- Inventory Dashboard - Auth & authorization foundation
-- Run once on a fresh Supabase project (SQL editor or `supabase db push`).
--
-- Design rules enforced here:
--   * A user with no active profile cannot read or write business data.
--   * Roles live in the database, never only in the UI.
--   * Clients can only SELECT their own profile; all changes go through
--     security-definer RPCs that re-check the caller's role.
--   * Every profile change is written to an append-only audit log.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Types
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_type
    where typname = 'user_role' and typnamespace = 'public'::regnamespace
  ) then
    create type public.user_role as enum ('admin', 'sales', 'warehouse', 'viewer');
  end if;
end
$$;

-- -----------------------------------------------------------------------------
-- 2. Tables
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  email      text not null,
  full_name  text,
  role       public.user_role not null default 'viewer',
  is_active  boolean not null default false,
  -- null + inactive = waiting for approval; non-null + inactive = disabled by an admin
  disabled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_email_format
    check (email ~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$'),
  constraint profiles_full_name_length
    check (full_name is null or char_length(full_name) between 2 and 120)
);

create unique index if not exists profiles_email_key
  on public.profiles (lower(email));

create table if not exists public.audit_log (
  id         bigint generated always as identity primary key,
  table_name text not null,
  record_id  uuid not null,
  action     text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_values jsonb,
  new_values jsonb,
  user_id    uuid,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_record_idx
  on public.audit_log (table_name, record_id, created_at desc);
create index if not exists audit_log_created_idx
  on public.audit_log (created_at desc);

-- -----------------------------------------------------------------------------
-- 3. Helpers used by RLS policies
--    SECURITY DEFINER + empty search_path prevents recursion and search-path
--    hijacking. These functions only report the *caller's own* access, so
--    exposing EXECUTE to authenticated users reveals nothing about other users.
-- -----------------------------------------------------------------------------
create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.is_active from public.profiles as p where p.id = (select auth.uid())),
    false
  );
$$;

create or replace function public.has_role(p_role public.user_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as p
    where p.id = (select auth.uid())
      and p.is_active
      and p.role = p_role
  );
$$;

create or replace function public.current_role()
returns public.user_role
language sql
stable
security definer
set search_path = ''
as $$
  select (
    select p.role
    from public.profiles as p
    where p.id = (select auth.uid()) and p.is_active
  );
$$;

-- -----------------------------------------------------------------------------
-- 4. Triggers: profile lifecycle, timestamps, audit trail
-- -----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Every newly signed-up account starts inactive ("pending approval") with
  -- the least-privileged role. An admin activates it and assigns a real role.
  insert into public.profiles (id, email, full_name, role, is_active)
  values (
    new.id,
    lower(new.email),
    nullif(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), ''),
    'viewer',
    false
  );
  return new;
end;
$$;

create or replace function public.handle_user_email_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is distinct from old.email then
    update public.profiles
       set email = lower(new.email), updated_at = now()
     where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.handle_user_email_changed();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.audit_profile_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid()); -- null for system/bootstrap changes
begin
  if tg_op = 'INSERT' then
    insert into public.audit_log (table_name, record_id, action, new_values, user_id)
    values ('profiles', new.id, 'INSERT', to_jsonb(new), v_actor);
    return new;
  elsif tg_op = 'UPDATE' then
    insert into public.audit_log (table_name, record_id, action, old_values, new_values, user_id)
    values ('profiles', new.id, 'UPDATE', to_jsonb(old), to_jsonb(new), v_actor);
    return new;
  end if;

  insert into public.audit_log (table_name, record_id, action, old_values, user_id)
  values ('profiles', old.id, 'DELETE', to_jsonb(old), v_actor);
  return old;
end;
$$;

drop trigger if exists profiles_audit on public.profiles;
create trigger profiles_audit
  after insert or update or delete on public.profiles
  for each row execute function public.audit_profile_changes();

-- -----------------------------------------------------------------------------
-- 5. Privileged RPCs
-- -----------------------------------------------------------------------------
-- Admin: approve a user, change a role, enable/disable an account, edit name.
create or replace function public.admin_update_profile(
  p_user_id   uuid,
  p_role      public.user_role default null,
  p_is_active boolean default null,
  p_full_name text default null,
  p_disabled  boolean default null
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller uuid := (select auth.uid());
  v_target public.profiles;
  v_other_active_admins integer;
  v_next_active boolean;
  v_next_disabled_at timestamptz;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_disabled = true and p_is_active = true then
    raise exception 'Conflicting status arguments' using errcode = '22023';
  end if;

  select * into v_target
  from public.profiles as p
  where p.id = p_user_id
  for update;

  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;

  -- Resolve the requested status into the two stored fields. Approving or
  -- enabling always clears disabled_at; disabling always clears is_active.
  if p_disabled = true or p_is_active = false then
    v_next_active := false;
    v_next_disabled_at := coalesce(v_target.disabled_at, now());
  elsif p_is_active = true or p_disabled = false then
    v_next_active := true;
    v_next_disabled_at := null;
  else
    v_next_active := v_target.is_active;
    v_next_disabled_at := v_target.disabled_at;
  end if;

  -- An admin must not be able to lock themselves out by demoting or
  -- deactivating their own account.
  if p_user_id = v_caller
     and (
       (p_role is not null and p_role <> v_target.role)
       or v_next_active <> v_target.is_active
     ) then
    raise exception 'You cannot change your own role or status' using errcode = '42501';
  end if;

  -- Never remove the last active administrator.
  if v_target.role = 'admin'::public.user_role
     and v_target.is_active
     and (
       (p_role is not null and p_role <> 'admin'::public.user_role)
       or v_next_active = false
     ) then
    select count(*) into v_other_active_admins
    from public.profiles as p
    where p.role = 'admin'::public.user_role
      and p.is_active
      and p.id <> p_user_id;

    if v_other_active_admins = 0 then
      raise exception 'At least one active administrator is required' using errcode = '23514';
    end if;
  end if;

  update public.profiles as p
     set role        = coalesce(p_role, p.role),
         is_active   = v_next_active,
         disabled_at = v_next_disabled_at,
         full_name   = coalesce(nullif(btrim(p_full_name), ''), p.full_name)
   where p.id = p_user_id
  returning p.* into v_target;

  return v_target;
end;
$$;

-- Self-service: a user may only edit their own display name.
create or replace function public.update_my_profile(p_full_name text)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller uuid := (select auth.uid());
  v_name text := nullif(btrim(p_full_name), '');
  v_target public.profiles;
begin
  if v_caller is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if v_name is null or char_length(v_name) not between 2 and 120 then
    raise exception 'Full name must be between 2 and 120 characters' using errcode = '22023';
  end if;

  update public.profiles as p
     set full_name = v_name
   where p.id = v_caller
  returning p.* into v_target;

  return v_target;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Grants and row-level security
-- -----------------------------------------------------------------------------
revoke all on public.profiles from anon, authenticated;
revoke all on public.audit_log from anon, authenticated;

grant select on public.profiles to authenticated;
grant select on public.audit_log to authenticated;

alter table public.profiles enable row level security;
alter table public.audit_log enable row level security;

drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin"
  on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or public.has_role('admin'::public.user_role)
  );

drop policy if exists "audit_log_admin_select" on public.audit_log;
create policy "audit_log_admin_select"
  on public.audit_log
  for select to authenticated
  using (public.has_role('admin'::public.user_role));

-- RLS policy expressions call these helpers as the invoking role.
grant execute on function public.is_active_user() to anon, authenticated;
grant execute on function public.has_role(public.user_role) to anon, authenticated;
grant execute on function public.current_role() to anon, authenticated;

revoke all on function public.admin_update_profile(uuid, public.user_role, boolean, text, boolean) from public;
grant execute on function public.admin_update_profile(uuid, public.user_role, boolean, text, boolean) to authenticated;

revoke all on function public.update_my_profile(text) from public;
grant execute on function public.update_my_profile(text) to authenticated;

-- Internal trigger functions are never called by clients.
revoke all on function public.handle_new_user() from public;
revoke all on function public.handle_user_email_changed() from public;
revoke all on function public.audit_profile_changes() from public;

commit;

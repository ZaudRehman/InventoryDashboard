-- =============================================================================
-- Company profile completeness, versioning and per-document seller snapshot.
-- =============================================================================

begin;

alter table public.settings
  add column if not exists country text,
  add column if not exists tagline_ar text,
  add column if not exists signatory_name text,
  add column if not exists signatory_title text,
  add column if not exists stamp_path text,
  add column if not exists profile_version integer not null default 1;

alter table public.documents
  add column if not exists seller_snapshot jsonb;

create or replace function public.company_profile_missing()
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.settings;
  missing text[] := '{}';
begin
  select * into s from public.settings where id limit 1;
  if not found then return array['Company profile']; end if;

  if nullif(btrim(coalesce(s.company_name, '')), '') is null then
    missing := missing || 'Company legal name (English)';
  end if;
  if nullif(btrim(coalesce(s.company_name_ar, '')), '') is null then
    missing := missing || 'Company legal name (Arabic)';
  end if;
  if nullif(btrim(coalesce(s.vat_number, '')), '') is null then
    missing := missing || 'VAT number';
  end if;
  if nullif(btrim(coalesce(s.seller_street, '')), '') is null then
    missing := missing || 'Street';
  end if;
  if nullif(btrim(coalesce(s.seller_district, '')), '') is null then
    missing := missing || 'District';
  end if;
  if nullif(btrim(coalesce(s.seller_city, '')), '') is null then
    missing := missing || 'City';
  end if;
  if nullif(btrim(coalesce(s.landline, '')), '') is null
     and nullif(btrim(coalesce(s.mobile, '')), '') is null then
    missing := missing || 'Landline or mobile';
  end if;
  return missing;
end;
$$;

create or replace function public.documents_snapshot_company()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.seller_snapshot is null then
    select to_jsonb(s) into new.seller_snapshot from public.settings as s where s.id limit 1;
  end if;
  return new;
end;
$$;

drop trigger if exists documents_snapshot_company on public.documents;
create trigger documents_snapshot_company
  before insert on public.documents
  for each row execute function public.documents_snapshot_company();

create or replace function public.settings_version_and_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb := to_jsonb(old) - 'updated_at' - 'profile_version';
  v_new jsonb := to_jsonb(new) - 'updated_at' - 'profile_version';
begin
  if v_old is distinct from v_new then
    new.profile_version := old.profile_version + 1;
    insert into public.audit_log
      (table_name, record_id, action, old_values, new_values, user_id)
    values
      ('settings', '1', 'updated', v_old, v_new, auth.uid());
  end if;
  return new;
end;
$$;

drop trigger if exists settings_version_and_audit on public.settings;
create trigger settings_version_and_audit
  before update on public.settings
  for each row execute function public.settings_version_and_audit();

create or replace function public.assert_company_profile_complete()
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  missing text[] := public.company_profile_missing();
begin
  if coalesce(array_length(missing, 1), 0) > 0 then
    raise exception 'Company profile incomplete: %', array_to_string(missing, ', ') using errcode = '23514';
  end if;
end;
$$;

revoke all on function public.company_profile_missing() from public;
grant execute on function public.company_profile_missing() to authenticated;
revoke all on function public.assert_company_profile_complete() from public;
grant execute on function public.assert_company_profile_complete() to authenticated;

commit;

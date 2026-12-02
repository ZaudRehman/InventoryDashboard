-- ===== supabase/migrations/0001_auth_foundation.sql =====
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


-- ===== supabase/migrations/0002_inventory.sql =====
-- =============================================================================
-- Inventory Dashboard - products, movements, settings, aggregation, import
-- Requires 0001_auth_foundation.sql (roles, RLS helpers, audit_log).
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Settings (single row)
-- -----------------------------------------------------------------------------
create table if not exists public.settings (
  id                       boolean primary key default true check (id),
  company_name              text,
  company_name_ar           text,
  address                   text,
  vat_number                text,
  commercial_registration   text,
  logo_path                 text,
  bank_details              text,
  vat_rate                  numeric(5, 2) not null default 15.00
                              check (vat_rate >= 0 and vat_rate <= 100),
  currency                  text not null default 'SAR',
  low_stock_threshold       integer not null default 10 check (low_stock_threshold >= 0),
  quotation_validity_days   integer not null default 15 check (quotation_validity_days > 0),
  document_number_formats   jsonb not null default
                              '{"invoice":"INV-{0000}","quotation":"QT-{0000}","credit_note":"CN-{0000}"}'::jsonb,
  terms                     text,
  updated_at                timestamptz not null default now()
);

insert into public.settings (id) values (true) on conflict (id) do nothing;

drop trigger if exists settings_set_updated_at on public.settings;
create trigger settings_set_updated_at
  before update on public.settings
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. Products and immutable stock movements
--    quantity is a cached total maintained only by the movement trigger.
-- -----------------------------------------------------------------------------
create table if not exists public.products (
  id                uuid primary key default gen_random_uuid(),
  sku               text,
  brand             text not null,
  name              text not null,
  name_ar           text,
  category          text,
  unit_price        numeric(14, 2),
  cost_price        numeric(14, 2),
  reorder_level     integer,
  pieces_per_carton integer,
  photo_path        text,
  quantity          integer not null default 0,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint products_sku_unique unique (sku),
  constraint products_brand_not_blank check (btrim(brand) <> ''),
  constraint products_name_not_blank check (btrim(name) <> ''),
  constraint products_price_nonnegative check (unit_price is null or unit_price >= 0),
  constraint products_cost_nonnegative check (cost_price is null or cost_price >= 0),
  constraint products_reorder_nonnegative check (reorder_level is null or reorder_level >= 0),
  constraint products_carton_positive check (pieces_per_carton is null or pieces_per_carton > 0)
);

-- Identity of an active product: explicit SKU when present, otherwise brand+name.
create unique index if not exists products_identity_key
  on public.products (lower(btrim(brand)), lower(btrim(name)))
  where is_active and sku is null;
create index if not exists products_brand_idx
  on public.products (brand) where is_active;
create index if not exists products_name_idx
  on public.products (lower(name)) where is_active;
create index if not exists products_quantity_idx
  on public.products (quantity) where is_active;

create table if not exists public.stock_movements (
  id          bigint generated always as identity primary key,
  product_id  uuid not null references public.products (id) on delete restrict,
  change      integer not null check (change <> 0),
  type        text not null check (type in
                ('opening', 'purchase', 'sale', 'return', 'adjustment', 'damage', 'sample')),
  reference   text,
  note        text,
  document_id uuid,
  user_id     uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

create index if not exists stock_movements_product_idx
  on public.stock_movements (product_id, created_at desc);
create index if not exists stock_movements_created_idx
  on public.stock_movements (created_at desc);

drop trigger if exists products_set_updated_at on public.products;
create trigger products_set_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

-- A movement is the only legal way to change quantity. The row lock taken by
-- this UPDATE makes simultaneous adjustments safe: no update can be lost.
create or replace function public.apply_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.products as p
     set quantity = p.quantity + new.change
   where p.id = new.product_id;
  if not found then
    raise exception 'Product not found' using errcode = 'P0002';
  end if;
  return new;
end;
$$;

drop trigger if exists products_apply_movement on public.stock_movements;
create trigger products_apply_movement
  after insert on public.stock_movements
  for each row execute function public.apply_stock_movement();

-- Product changes are audited (price edits included, FR-P9).
create or replace function public.audit_product_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    insert into public.audit_log (table_name, record_id, action, new_values, user_id)
    values ('products', new.id, 'INSERT', to_jsonb(new), v_actor);
    return new;
  elsif tg_op = 'UPDATE' then
    insert into public.audit_log (table_name, record_id, action, old_values, new_values, user_id)
    values ('products', new.id, 'UPDATE', to_jsonb(old), to_jsonb(new), v_actor);
    return new;
  end if;
  insert into public.audit_log (table_name, record_id, action, old_values, user_id)
  values ('products', old.id, 'DELETE', to_jsonb(old), v_actor);
  return old;
end;
$$;

drop trigger if exists products_audit on public.products;
create trigger products_audit
  after insert or update or delete on public.products
  for each row execute function public.audit_product_changes();

-- -----------------------------------------------------------------------------
-- 3. Read models and privileged writes
-- -----------------------------------------------------------------------------
create or replace function public.get_inventory_brands()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(b.brand order by b.brand), '[]'::jsonb)
  from (
    select distinct btrim(p.brand) as brand
    from public.products as p
    where p.is_active and public.is_active_user()
  ) as b;
$$;

create or replace function public.get_inventory_dashboard(
  p_search  text default '',
  p_brand   text default null,
  p_status  text default null,
  p_sort    text default 'name',
  p_dir     text default 'asc',
  p_limit   integer default 50,
  p_offset  integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_threshold       integer;
  v_order           text;
  v_direction       text;
  v_search          text := trim(coalesce(p_search, ''));
  v_brand           text := nullif(btrim(coalesce(p_brand, '')), '');
  v_status          text := nullif(coalesce(p_status, ''), '');
  v_items           jsonb;
  v_total_products  bigint;
  v_total_pieces    bigint;
  v_total_value     numeric;
  v_out_count       bigint;
  v_low_count       bigint;
  v_noprice_count   bigint;
  v_filtered_count  bigint;
  v_filtered_pieces bigint;
  v_filtered_value  numeric;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select s.low_stock_threshold into v_threshold from public.settings as s where s.id limit 1;
  v_threshold := coalesce(v_threshold, 0);

  -- Whitelist sort keys and direction: no caller text is interpolated as SQL.
  v_order := case p_sort
    when 'brand' then 'brand'
    when 'name' then 'name'
    when 'quantity' then 'quantity'
    when 'unit_price' then 'unit_price'
    when 'status' then 'status'
    else 'name'
  end;
  v_direction := case when lower(coalesce(p_dir, 'asc')) = 'desc' then 'desc' else 'asc' end;
  p_limit := least(greatest(coalesce(p_limit, 50), 1), 100000);
  p_offset := greatest(coalesce(p_offset, 0), 0);
  if v_status not in ('out', 'low', 'ok') then v_status := null; end if;

  -- Totals always describe the whole live catalogue, never the current filter.
  select count(*),
         coalesce(sum(p.quantity), 0),
         coalesce(sum(p.quantity * coalesce(p.unit_price, 0)), 0),
         count(*) filter (where p.quantity <= 0),
         count(*) filter (where p.quantity > 0 and p.quantity <= coalesce(p.reorder_level, v_threshold)),
         count(*) filter (where p.unit_price is null)
    into v_total_products, v_total_pieces, v_total_value,
         v_out_count, v_low_count, v_noprice_count
    from public.products as p
   where p.is_active;

  with filtered as (
    select p.quantity,
           p.unit_price,
           case
             when p.quantity <= 0 then 'out'
             when p.quantity <= coalesce(p.reorder_level, v_threshold) then 'low'
             else 'ok'
           end as status
      from public.products as p
     where p.is_active
       and (v_search = '' or p.name ilike '%' || v_search || '%'
            or coalesce(p.sku, '') ilike '%' || v_search || '%')
       and (v_brand is null or btrim(p.brand) = v_brand)
       and (v_status is null or (
             case
               when p.quantity <= 0 then 'out'
               when p.quantity <= coalesce(p.reorder_level, v_threshold) then 'low'
               else 'ok'
             end
           ) = v_status)
  )
  select count(*), coalesce(sum(quantity), 0),
         coalesce(sum(quantity * coalesce(unit_price, 0)), 0)
    into v_filtered_count, v_filtered_pieces, v_filtered_value
    from filtered;

  execute format($query$
    with filtered as (
      select p.id, p.sku, p.brand, p.name, p.name_ar, p.category, p.quantity,
             p.unit_price, p.reorder_level,
             case
               when p.quantity <= 0 then 'out'
               when p.quantity <= coalesce(p.reorder_level, $3) then 'low'
               else 'ok'
             end as status
        from public.products as p
       where p.is_active
         and ($1 = '' or p.name ilike '%%' || $1 || '%%'
              or coalesce(p.sku, '') ilike '%%' || $1 || '%%')
         and ($2 is null or btrim(p.brand) = $2)
         and ($4 is null or (
               case
                 when p.quantity <= 0 then 'out'
                 when p.quantity <= coalesce(p.reorder_level, $3) then 'low'
                 else 'ok'
               end
             ) = $4)
    )
    select coalesce(jsonb_agg(to_jsonb(f) order by %I %s, name asc), '[]'::jsonb)
      from (select * from filtered limit $5 offset $6) as f
  $query$, v_order, v_direction)
    into v_items
    using v_search, v_brand, v_threshold, v_status, p_limit, p_offset;

  return jsonb_build_object(
    'threshold', v_threshold,
    'items', v_items,
    'totals', jsonb_build_object(
      'products', v_total_products,
      'pieces', v_total_pieces,
      'value', v_total_value,
      'out', v_out_count,
      'low', v_low_count,
      'noPrice', v_noprice_count
    ),
    'filtered', jsonb_build_object(
      'count', v_filtered_count,
      'pieces', v_filtered_pieces,
      'value', v_filtered_value
    )
  );
end;
$$;

create or replace function public.admin_update_settings(
  p_low_stock_threshold     integer default null,
  p_vat_rate                numeric default null,
  p_currency                text default null,
  p_company_name            text default null,
  p_company_name_ar         text default null,
  p_address                 text default null,
  p_vat_number              text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms                   text default null
)
returns public.settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.settings;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_low_stock_threshold is not null and p_low_stock_threshold < 0 then
    raise exception 'Low-stock threshold cannot be negative' using errcode = '22023';
  end if;
  if p_vat_rate is not null and (p_vat_rate < 0 or p_vat_rate > 100) then
    raise exception 'VAT rate must be between 0 and 100' using errcode = '22023';
  end if;
  if p_quotation_validity_days is not null and p_quotation_validity_days <= 0 then
    raise exception 'Validity must be at least one day' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold     = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate                = coalesce(p_vat_rate, s.vat_rate),
         currency                = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name            = coalesce(p_company_name, s.company_name),
         company_name_ar         = coalesce(p_company_name_ar, s.company_name_ar),
         address                 = coalesce(p_address, s.address),
         vat_number              = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms                   = coalesce(p_terms, s.terms)
   where s.id
  returning s.* into v_result;

  return v_result;
end;
$$;

-- Import: validates every row server-side, skips or updates duplicates, and
-- records opening/adjustment movements so quantity stays auditable.
create or replace function public.import_products(
  p_items jsonb,
  p_update_existing boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_row integer := 0;
  v_brand text;
  v_name text;
  v_sku text;
  v_qty_raw text;
  v_price_raw text;
  v_cost_raw text;
  v_reorder_raw text;
  v_carton_raw text;
  v_qty integer;
  v_price numeric;
  v_cost numeric;
  v_reorder integer;
  v_carton integer;
  v_existing public.products;
  v_product_id uuid;
  v_message text;
  v_inserted integer := 0;
  v_updated integer := 0;
  v_skipped integer := 0;
  v_errors jsonb := '[]'::jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_items), '') <> 'array' then
    raise exception 'Items must be an array' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) as items(value) loop
    v_row := v_row + 1;
    v_name := null;
    begin
      v_brand  := nullif(btrim(coalesce(v_item ->> 'brand', '')), '');
      v_name   := nullif(btrim(coalesce(v_item ->> 'name', '')), '');
      v_sku    := nullif(btrim(coalesce(v_item ->> 'sku', '')), '');

      -- Blank spacer rows and the typed TOTAL row in the source workbook are
      -- not products and are silently ignored.
      if (v_brand is null and v_name is null)
         or upper(coalesce(v_name, '')) = 'TOTAL' then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      if v_brand is null or v_name is null then
        raise exception 'Brand and name are required';
      end if;
      if char_length(v_brand) > 120 or char_length(v_name) > 200 then
        raise exception 'Brand or name is too long';
      end if;

      v_qty_raw := nullif(btrim(coalesce(v_item ->> 'quantity', '')), '');
      if v_qty_raw is null or v_qty_raw !~ '^\d+$' then
        raise exception 'Quantity must be a whole number of zero or more';
      end if;
      v_qty := v_qty_raw::integer;

      v_price_raw := nullif(btrim(coalesce(v_item ->> 'unit_price', '')), '');
      if v_price_raw is not null and v_price_raw !~ '^\d+(\.\d{1,2})?$' then
        raise exception 'Price must be a positive number with at most 2 decimals';
      end if;
      v_price := case when v_price_raw is null then null else v_price_raw::numeric end;

      v_cost_raw := nullif(btrim(coalesce(v_item ->> 'cost_price', '')), '');
      if v_cost_raw is not null and v_cost_raw !~ '^\d+(\.\d{1,2})?$' then
        raise exception 'Cost price must be a positive number with at most 2 decimals';
      end if;
      v_cost := case when v_cost_raw is null then null else v_cost_raw::numeric end;

      v_reorder_raw := nullif(btrim(coalesce(v_item ->> 'reorder_level', '')), '');
      if v_reorder_raw is not null and v_reorder_raw !~ '^\d+$' then
        raise exception 'Reorder level must be a whole number';
      end if;
      v_reorder := case when v_reorder_raw is null then null else v_reorder_raw::integer end;

      v_carton_raw := nullif(btrim(coalesce(v_item ->> 'pieces_per_carton', '')), '');
      if v_carton_raw is not null and v_carton_raw !~ '^\d+$' then
        raise exception 'Pieces per carton must be a whole number';
      end if;
      v_carton := case when v_carton_raw is null then null else v_carton_raw::integer end;
      if v_carton = 0 then
        raise exception 'Pieces per carton must be greater than zero';
      end if;

      select p.* into v_existing
        from public.products as p
       where (v_sku is not null and upper(p.sku) = upper(v_sku))
          or (v_sku is null and lower(btrim(p.brand)) = lower(v_brand)
                           and lower(btrim(p.name)) = lower(v_name))
       order by case when v_sku is not null and upper(p.sku) = upper(v_sku) then 0 else 1 end
       limit 1;

      if found then
        if not p_update_existing then
          v_skipped := v_skipped + 1;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row, 'name', v_name, 'kind', 'duplicate',
            'message', 'Duplicate product skipped'));
          continue;
        end if;

        select p.* into v_existing
          from public.products as p where p.id = v_existing.id for update;

        update public.products as p
           set sku               = coalesce(v_sku, p.sku),
               brand             = v_brand,
               name              = v_name,
               name_ar           = nullif(btrim(coalesce(v_item ->> 'name_ar', '')), ''),
               category          = nullif(btrim(coalesce(v_item ->> 'category', '')), ''),
               unit_price        = v_price,
               cost_price        = v_cost,
               reorder_level     = v_reorder,
               pieces_per_carton = v_carton
         where p.id = v_existing.id;

        if v_qty <> v_existing.quantity then
          insert into public.stock_movements
            (product_id, change, type, reference, note, user_id)
          values (v_existing.id, v_qty - v_existing.quantity, 'adjustment',
                  'import', 'Import update', auth.uid());
        end if;
        v_updated := v_updated + 1;
      else
        insert into public.products
          (sku, brand, name, name_ar, category, unit_price, cost_price,
           reorder_level, pieces_per_carton, quantity)
        values
          (v_sku, v_brand, v_name,
           nullif(btrim(coalesce(v_item ->> 'name_ar', '')), ''),
           nullif(btrim(coalesce(v_item ->> 'category', '')), ''),
           v_price, v_cost, v_reorder, v_carton, 0)
        returning id into v_product_id;

        insert into public.stock_movements
          (product_id, change, type, reference, note, user_id)
        values (v_product_id, v_qty, 'opening', 'import',
                'Imported opening balance', auth.uid());

        v_inserted := v_inserted + 1;
      end if;
    exception when others then
      v_message := sqlerrm;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row,
        'name', coalesce(v_name, ''),
        'kind', 'error',
        'message', case
          when v_message like 'invalid input syntax for type numeric%'
            then 'Price must be a number'
          when v_message like 'duplicate key value%'
            then 'Duplicate SKU or identity'
          else v_message
        end
      ));
    end;
  end loop;

  return jsonb_build_object(
    'inserted', v_inserted,
    'updated', v_updated,
    'skipped', v_skipped,
    'errors', v_errors
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Grants and row-level security
-- -----------------------------------------------------------------------------
revoke all on public.products from anon, authenticated;
revoke all on public.stock_movements from anon, authenticated;
revoke all on public.settings from anon, authenticated;

grant select on public.products to authenticated;
grant select on public.stock_movements to authenticated;
grant select on public.settings to authenticated;

alter table public.products enable row level security;
alter table public.stock_movements enable row level security;
alter table public.settings enable row level security;

drop policy if exists "products_select_active" on public.products;
create policy "products_select_active"
  on public.products for select to authenticated
  using (is_active and public.is_active_user());

drop policy if exists "movements_select_active" on public.stock_movements;
create policy "movements_select_active"
  on public.stock_movements for select to authenticated
  using (public.is_active_user());

drop policy if exists "settings_select_active" on public.settings;
create policy "settings_select_active"
  on public.settings for select to authenticated
  using (public.is_active_user());

revoke all on function public.get_inventory_brands() from public;
grant execute on function public.get_inventory_brands() to authenticated;

revoke all on function public.get_inventory_dashboard(text, text, text, text, text, integer, integer) from public;
grant execute on function public.get_inventory_dashboard(text, text, text, text, text, integer, integer) to authenticated;

revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text) from public;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text) to authenticated;

revoke all on function public.import_products(jsonb, boolean) from public;
grant execute on function public.import_products(jsonb, boolean) to authenticated;

revoke all on function public.apply_stock_movement() from public;
revoke all on function public.audit_product_changes() from public;

commit;


-- ===== supabase/migrations/0003_product_details.sql =====
-- =============================================================================
-- Product info page - editable details, audited movements, stocktake,
-- archiving, photo storage and history views.
-- Requires 0001 and 0002.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. New product fields and settings switch
-- -----------------------------------------------------------------------------
-- Admins must still be able to open an archived product to restore it.
drop policy if exists "products_select_active" on public.products;
create policy "products_select_active"
  on public.products for select to authenticated
  using (
    public.is_active_user()
    and (is_active or public.has_role('admin'::public.user_role))
  );

alter table public.products
  add column if not exists notes text,
  add column if not exists wattage text,
  add column if not exists colour_temperature text,
  add column if not exists supplier text,
  add column if not exists archived_at timestamptz;

alter table public.settings
  add column if not exists allow_negative_stock boolean not null default false;

alter table public.products drop constraint if exists products_wattage_length;
alter table public.products
  add constraint products_wattage_length check (wattage is null or char_length(wattage) <= 40);

alter table public.products drop constraint if exists products_colour_temperature_length;
alter table public.products
  add constraint products_colour_temperature_length
  check (colour_temperature is null or char_length(colour_temperature) <= 40);

-- -----------------------------------------------------------------------------
-- 2. Privileged product writes
-- -----------------------------------------------------------------------------
create or replace function public.update_product(
  p_id uuid,
  p_sku text default null,
  p_brand text default null,
  p_name text default null,
  p_name_ar text default null,
  p_category text default null,
  p_unit_price numeric default null,
  p_cost_price numeric default null,
  p_reorder_level integer default null,
  p_pieces_per_carton integer default null,
  p_wattage text default null,
  p_colour_temperature text default null,
  p_supplier text default null,
  p_notes text default null,
  p_photo_path text default null
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.products;
  v_sku text := nullif(btrim(coalesce(p_sku, '')), '');
  v_brand text := nullif(btrim(coalesce(p_brand, '')), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select p.* into v_target from public.products as p where p.id = p_id for update;
  if not found then
    raise exception 'Product not found' using errcode = 'P0002';
  end if;
  if v_target.archived_at is not null then
    raise exception 'Archived products cannot be edited' using errcode = '23514';
  end if;

  v_brand := coalesce(v_brand, v_target.brand);
  v_name := coalesce(v_name, v_target.name);
  if char_length(v_brand) > 120 or char_length(v_name) > 200 then
    raise exception 'Brand or name is too long' using errcode = '22023';
  end if;
  if p_unit_price is not null and p_unit_price < 0 then
    raise exception 'Price cannot be negative' using errcode = '22023';
  end if;
  if p_cost_price is not null and p_cost_price < 0 then
    raise exception 'Cost price cannot be negative' using errcode = '22023';
  end if;
  if p_reorder_level is not null and p_reorder_level < 0 then
    raise exception 'Reorder level cannot be negative' using errcode = '22023';
  end if;
  if p_pieces_per_carton is not null and p_pieces_per_carton <= 0 then
    raise exception 'Pieces per carton must be positive' using errcode = '22023';
  end if;

  update public.products as p
     set sku                = coalesce(v_sku, p.sku),
         brand              = v_brand,
         name               = v_name,
         name_ar            = coalesce(nullif(btrim(coalesce(p_name_ar, '')), ''), p.name_ar),
         category           = coalesce(nullif(btrim(coalesce(p_category, '')), ''), p.category),
         unit_price         = case when p_unit_price is null then p.unit_price else p_unit_price end,
         cost_price         = case when p_cost_price is null then p.cost_price else p_cost_price end,
         reorder_level      = case when p_reorder_level is null then p.reorder_level else p_reorder_level end,
         pieces_per_carton  = case when p_pieces_per_carton is null then p.pieces_per_carton else p_pieces_per_carton end,
         wattage            = coalesce(nullif(btrim(coalesce(p_wattage, '')), ''), p.wattage),
         colour_temperature = coalesce(nullif(btrim(coalesce(p_colour_temperature, '')), ''), p.colour_temperature),
         supplier           = coalesce(nullif(btrim(coalesce(p_supplier, '')), ''), p.supplier),
         notes              = coalesce(p_notes, p.notes),
         photo_path         = case when p_photo_path = '' then null
                                   else coalesce(p_photo_path, p.photo_path) end
   where p.id = p_id
  returning p.* into v_target;

  return v_target;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Stock movements: every change is recorded, never a direct quantity edit.
--    The row lock serialises simultaneous users so no update is lost.
-- -----------------------------------------------------------------------------
create or replace function public.record_stock_movement(
  p_product_id uuid,
  p_change integer,
  p_type text,
  p_reference text default null,
  p_note text default null,
  p_allow_negative boolean default false
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.products;
  v_global_allow boolean;
  v_new_quantity integer;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_change is null or p_change = 0 then
    raise exception 'Change must be a non-zero whole number' using errcode = '22023';
  end if;
  if p_type not in ('opening', 'purchase', 'sale', 'return', 'adjustment', 'damage', 'sample') then
    raise exception 'Unknown movement type' using errcode = '22023';
  end if;

  select p.* into v_product from public.products as p where p.id = p_product_id for update;
  if not found then
    raise exception 'Product not found' using errcode = 'P0002';
  end if;
  if v_product.archived_at is not null then
    raise exception 'Archived products cannot be moved' using errcode = '23514';
  end if;

  v_new_quantity := v_product.quantity + p_change;
  select s.allow_negative_stock into v_global_allow from public.settings as s where s.id limit 1;

  if v_new_quantity < 0
     and not coalesce(v_global_allow, false)
     and not (public.has_role('admin'::public.user_role) and coalesce(p_allow_negative, false)) then
    raise exception 'Insufficient stock: this movement would make quantity negative'
      using errcode = '23514';
  end if;

  insert into public.stock_movements
    (product_id, change, type, reference, note, user_id)
  values
    (p_product_id, p_change, p_type,
     nullif(btrim(coalesce(p_reference, '')), ''),
     nullif(btrim(coalesce(p_note, '')), ''),
     auth.uid());

  select p.* into v_product from public.products as p where p.id = p_product_id;
  return v_product;
end;
$$;

create or replace function public.stocktake_product(
  p_product_id uuid,
  p_counted integer,
  p_note text default null
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.products;
  v_difference integer;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_counted is null or p_counted < 0 then
    raise exception 'Counted quantity cannot be negative' using errcode = '22023';
  end if;

  select p.* into v_product from public.products as p where p.id = p_product_id for update;
  if not found then
    raise exception 'Product not found' using errcode = 'P0002';
  end if;
  if v_product.archived_at is not null then
    raise exception 'Archived products cannot be counted' using errcode = '23514';
  end if;

  -- A physical count is never negative; the resulting adjustment can only
  -- bring the stored quantity to the counted (non-negative) value.
  v_difference := p_counted - v_product.quantity;
  if v_difference <> 0 then
    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (p_product_id, v_difference, 'adjustment', 'stocktake',
       nullif(btrim(coalesce(p_note, '')), ''), auth.uid());
  end if;

  select p.* into v_product from public.products as p where p.id = p_product_id;
  return v_product;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Archive / restore (FR-P7). Old documents keep pointing at the same row.
-- -----------------------------------------------------------------------------
create or replace function public.archive_product(p_id uuid)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.products;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select p.* into v_product from public.products as p where p.id = p_id for update;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;

  if v_product.archived_at is null then
    update public.products as p
       set is_active = false, archived_at = now()
     where p.id = p_id
    returning p.* into v_product;
  end if;
  return v_product;
end;
$$;

create or replace function public.restore_product(p_id uuid)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.products;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select p.* into v_product from public.products as p where p.id = p_id for update;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;

  if v_product.archived_at is not null then
    update public.products as p
       set is_active = true, archived_at = null
     where p.id = p_id
    returning p.* into v_product;
  end if;
  return v_product;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. History views
-- -----------------------------------------------------------------------------
create or replace function public.get_product_movements(
  p_product_id uuid,
  p_type text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filter_type text := nullif(coalesce(p_type, ''), '');
  v_items jsonb;
  v_count bigint;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_filter_type is not null
     and v_filter_type not in ('opening', 'purchase', 'sale', 'return', 'adjustment', 'damage', 'sample') then
    v_filter_type := null;
  end if;

  with filtered as (
    select m.id, m.change, m.type, m.reference, m.note, m.created_at,
           coalesce(pr.full_name, pr.email, 'System') as actor
      from public.stock_movements as m
      left join public.profiles as pr on pr.id = m.user_id
     where m.product_id = p_product_id
       and (v_filter_type is null or m.type = v_filter_type)
       and (p_from is null or m.created_at >= p_from)
       and (p_to is null or m.created_at <= p_to)
  ),
  paged as (
    select f.*, count(*) over () as total_count
      from filtered as f
     order by f.created_at desc, f.id desc
     limit v_limit offset v_offset
  )
  select coalesce(max(total_count), 0),
         coalesce(jsonb_agg(jsonb_build_object(
                    'id', id, 'change', change, 'type', type,
                    'reference', reference, 'note', note,
                    'created_at', created_at, 'actor', actor
                  ) order by created_at desc, id desc), '[]'::jsonb)
    into v_count, v_items
    from paged;

  return jsonb_build_object('count', v_count, 'items', v_items);
end;
$$;

create or replace function public.get_archived_products()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(p) order by p.archived_at desc), '[]'::jsonb)
  from public.products as p
   where public.is_active_user()
     and public.has_role('admin'::public.user_role)
     and p.archived_at is not null;
$$;

-- Price changes are a subset of the product audit trail (FR-P9).
create or replace function public.get_product_price_history(p_product_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(entry order by entry -> 'created_at' desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
             'id', a.id,
             'created_at', a.created_at,
             'actor', coalesce(pr.full_name, pr.email, 'System'),
             'old_price', a.old_values -> 'unit_price',
             'new_price', a.new_values -> 'unit_price',
             'old_cost', a.old_values -> 'cost_price',
             'new_cost', a.new_values -> 'cost_price'
           ) as entry
      from public.audit_log as a
      left join public.profiles as pr on pr.id = a.user_id
     where public.is_active_user()
       and a.table_name = 'products'
       and a.record_id = p_product_id
       and a.action = 'UPDATE'
       and (
         (a.old_values -> 'unit_price') is distinct from (a.new_values -> 'unit_price')
         or (a.old_values -> 'cost_price') is distinct from (a.new_values -> 'cost_price')
       )
     order by a.created_at desc
     limit 100
  ) as changes;
$$;

-- Replace the settings RPC with an 11-argument version (avoid overloading).
drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text
);

create or replace function public.admin_update_settings(
  p_low_stock_threshold     integer default null,
  p_vat_rate                numeric default null,
  p_currency                text default null,
  p_company_name            text default null,
  p_company_name_ar         text default null,
  p_address                 text default null,
  p_vat_number              text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms                   text default null,
  p_allow_negative_stock    boolean default null
)
returns public.settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.settings;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_low_stock_threshold is not null and p_low_stock_threshold < 0 then
    raise exception 'Low-stock threshold cannot be negative' using errcode = '22023';
  end if;
  if p_vat_rate is not null and (p_vat_rate < 0 or p_vat_rate > 100) then
    raise exception 'VAT rate must be between 0 and 100' using errcode = '22023';
  end if;
  if p_quotation_validity_days is not null and p_quotation_validity_days <= 0 then
    raise exception 'Validity must be at least one day' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold     = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate                = coalesce(p_vat_rate, s.vat_rate),
         currency                = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name            = coalesce(p_company_name, s.company_name),
         company_name_ar         = coalesce(p_company_name_ar, s.company_name_ar),
         address                 = coalesce(p_address, s.address),
         vat_number              = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms                   = coalesce(p_terms, s.terms),
         allow_negative_stock    = coalesce(p_allow_negative_stock, s.allow_negative_stock)
   where s.id
  returning s.* into v_result;

  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Photo storage (free Supabase Storage bucket, 5 MB per file)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-photos',
  'product-photos',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
   set public = excluded.public,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "product_photos_read" on storage.objects;
create policy "product_photos_read"
  on storage.objects for select to authenticated
  using (bucket_id = 'product-photos' and public.is_active_user());

drop policy if exists "product_photos_write" on storage.objects;
create policy "product_photos_write"
  on storage.objects for all to authenticated
  using (
    bucket_id = 'product-photos'
    and (public.has_role('admin'::public.user_role)
         or public.has_role('warehouse'::public.user_role))
  )
  with check (
    bucket_id = 'product-photos'
    and (public.has_role('admin'::public.user_role)
         or public.has_role('warehouse'::public.user_role))
  );

-- -----------------------------------------------------------------------------
-- 7. Grants
-- -----------------------------------------------------------------------------
revoke all on function public.update_product(uuid, text, text, text, text, text, numeric, numeric, integer, integer, text, text, text, text, text) from public;
grant execute on function public.update_product(uuid, text, text, text, text, text, numeric, numeric, integer, integer, text, text, text, text, text) to authenticated;

revoke all on function public.record_stock_movement(uuid, integer, text, text, text, boolean) from public;
grant execute on function public.record_stock_movement(uuid, integer, text, text, text, boolean) to authenticated;

revoke all on function public.stocktake_product(uuid, integer, text) from public;
grant execute on function public.stocktake_product(uuid, integer, text) to authenticated;

revoke all on function public.archive_product(uuid) from public;
grant execute on function public.archive_product(uuid) to authenticated;

revoke all on function public.restore_product(uuid) from public;
grant execute on function public.restore_product(uuid) to authenticated;

revoke all on function public.get_product_movements(uuid, text, timestamptz, timestamptz, integer, integer) from public;
grant execute on function public.get_product_movements(uuid, text, timestamptz, timestamptz, integer, integer) to authenticated;

revoke all on function public.get_product_price_history(uuid) from public;
grant execute on function public.get_product_price_history(uuid) to authenticated;

revoke all on function public.get_archived_products() from public;
grant execute on function public.get_archived_products() to authenticated;

revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean) from public;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean) to authenticated;

commit;


-- ===== supabase/migrations/0004_invoicing.sql =====
-- =============================================================================
-- Invoicing - customers, atomic document creation, numbering, stock deduction,
-- payments, delivery, credit notes and voids.
-- Requires 0001, 0002, 0003.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Types and tables
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'document_type' and typnamespace = 'public'::regnamespace) then
    create type public.document_type as enum ('invoice', 'quotation', 'credit_note');
  end if;
  if not exists (select 1 from pg_type where typname = 'document_status' and typnamespace = 'public'::regnamespace) then
    create type public.document_status as enum
      ('draft', 'issued', 'paid', 'part_paid', 'void', 'sent', 'accepted', 'rejected', 'expired');
  end if;
  if not exists (select 1 from pg_type where typname = 'delivery_status' and typnamespace = 'public'::regnamespace) then
    create type public.delivery_status as enum ('not_delivered', 'delivered');
  end if;
  if not exists (select 1 from pg_type where typname = 'payment_method' and typnamespace = 'public'::regnamespace) then
    create type public.payment_method as enum ('cash', 'bank_transfer', 'card', 'cheque');
  end if;
end
$$;

create table if not exists public.customers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  name_ar    text,
  vat_number text,
  address    text,
  phone      text,
  email      text,
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customers_name_not_blank check (btrim(name) <> ''),
  constraint customers_email_format check (
    email is null or email ~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$'
  )
);
create index if not exists customers_name_idx on public.customers (lower(name));

create table if not exists public.number_sequences (
  doc_type    public.document_type primary key,
  next_number bigint not null default 1 check (next_number > 0)
);
insert into public.number_sequences (doc_type, next_number)
values ('invoice', 1), ('quotation', 1), ('credit_note', 1)
on conflict (doc_type) do nothing;

create table if not exists public.documents (
  id                  uuid primary key default gen_random_uuid(),
  type                public.document_type not null,
  number              text not null,
  status              public.document_status not null default 'draft',
  customer_id         uuid not null references public.customers (id) on delete restrict,
  original_document_id uuid references public.documents (id) on delete restrict,
  issue_date          date not null default current_date,
  due_date            date,
  valid_until         date,
  currency            text not null default 'SAR',
  subtotal            numeric(14, 2) not null default 0,
  discount            numeric(14, 2) not null default 0,
  vat_amount          numeric(14, 2) not null default 0,
  total               numeric(14, 2) not null default 0,
  notes               text,
  terms               text,
  delivery_status     public.delivery_status not null default 'not_delivered',
  delivered_at        timestamptz,
  delivery_remarks    text,
  version             integer not null default 1,
  created_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint documents_number_unique unique (type, number)
);
create index if not exists documents_type_status_idx
  on public.documents (type, status, issue_date desc);
create index if not exists documents_customer_idx on public.documents (customer_id);

create table if not exists public.document_lines (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  product_id  uuid not null references public.products (id) on delete restrict,
  description text not null,
  quantity    numeric(12, 3) not null check (quantity > 0),
  unit_price  numeric(14, 2) not null check (unit_price >= 0),
  discount    numeric(14, 2) not null default 0 check (discount >= 0),
  vat_rate    numeric(5, 2) not null default 15 check (vat_rate >= 0 and vat_rate <= 100),
  line_total  numeric(14, 2) not null
);
create index if not exists document_lines_document_idx
  on public.document_lines (document_id);

create table if not exists public.payments (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  amount      numeric(14, 2) not null check (amount > 0),
  method      public.payment_method not null,
  paid_at     timestamptz not null default now(),
  reference   text,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists payments_document_idx on public.payments (document_id);

drop trigger if exists documents_set_updated_at on public.documents;
create trigger documents_set_updated_at
  before update on public.documents
  for each row execute function public.set_updated_at();

drop trigger if exists customers_set_updated_at on public.customers;
create trigger customers_set_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();

create or replace function public.audit_document_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if tg_op = 'UPDATE' then
    insert into public.audit_log (table_name, record_id, action, old_values, new_values, user_id)
    values ('documents', new.id, 'UPDATE', to_jsonb(old), to_jsonb(new), v_actor);
    return new;
  end if;
  if tg_op = 'INSERT' then
    insert into public.audit_log (table_name, record_id, action, new_values, user_id)
    values ('documents', new.id, 'INSERT', to_jsonb(new), v_actor);
    return new;
  end if;
  insert into public.audit_log (table_name, record_id, action, old_values, user_id)
  values ('documents', old.id, 'DELETE', to_jsonb(old), v_actor);
  return old;
end;
$$;

drop trigger if exists documents_audit on public.documents;
create trigger documents_audit
  after insert or update or delete on public.documents
  for each row execute function public.audit_document_changes();

-- -----------------------------------------------------------------------------
-- 2. Numbering and settings
-- -----------------------------------------------------------------------------
create or replace function public.format_document_number(
  p_type public.document_type,
  p_number bigint
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_formats jsonb;
  v_format text;
  v_token text;
begin
  select s.document_number_formats into v_formats from public.settings as s where s.id limit 1;
  v_format := coalesce(v_formats ->> p_type::text, p_type::text || '-{0000}');
  v_token := substring(v_format from '\{0+\}');
  if v_token is null then return v_format || p_number::text; end if;
  return replace(v_format, v_token, lpad(p_number::text, char_length(v_token) - 2, '0'));
end;
$$;

alter table public.settings
  add column if not exists zatca_enabled boolean not null default false;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text, boolean
);

create or replace function public.admin_update_settings(
  p_low_stock_threshold     integer default null,
  p_vat_rate                numeric default null,
  p_currency                text default null,
  p_company_name            text default null,
  p_company_name_ar         text default null,
  p_address                 text default null,
  p_vat_number              text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms                   text default null,
  p_allow_negative_stock    boolean default null,
  p_zatca_enabled           boolean default null
)
returns public.settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.settings;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_low_stock_threshold is not null and p_low_stock_threshold < 0 then
    raise exception 'Low-stock threshold cannot be negative' using errcode = '22023';
  end if;
  if p_vat_rate is not null and (p_vat_rate < 0 or p_vat_rate > 100) then
    raise exception 'VAT rate must be between 0 and 100' using errcode = '22023';
  end if;
  if p_quotation_validity_days is not null and p_quotation_validity_days <= 0 then
    raise exception 'Validity must be at least one day' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold     = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate                = coalesce(p_vat_rate, s.vat_rate),
         currency                = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name            = coalesce(p_company_name, s.company_name),
         company_name_ar         = coalesce(p_company_name_ar, s.company_name_ar),
         address                 = coalesce(p_address, s.address),
         vat_number              = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms                   = coalesce(p_terms, s.terms),
         allow_negative_stock    = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled           = coalesce(p_zatca_enabled, s.zatca_enabled)
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Customers
-- -----------------------------------------------------------------------------
create or replace function public.create_customer(
  p_name text,
  p_name_ar text default null,
  p_vat_number text default null,
  p_address text default null,
  p_phone text default null,
  p_email text default null,
  p_notes text default null
)
returns public.customers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.customers;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_name is null or char_length(v_name) > 200 then
    raise exception 'Customer name is required and must be under 200 characters' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then
    raise exception 'Invalid email address' using errcode = '22023';
  end if;

  insert into public.customers (name, name_ar, vat_number, address, phone, email, notes)
  values (
    v_name,
    nullif(btrim(coalesce(p_name_ar, '')), ''),
    nullif(btrim(coalesce(p_vat_number, '')), ''),
    nullif(btrim(coalesce(p_address, '')), ''),
    nullif(btrim(coalesce(p_phone, '')), ''),
    v_email,
    nullif(btrim(coalesce(p_notes, '')), '')
  )
  returning * into v_result;
  return v_result;
end;
$$;

create or replace function public.update_customer(
  p_id uuid,
  p_name text default null,
  p_name_ar text default null,
  p_vat_number text default null,
  p_address text default null,
  p_phone text default null,
  p_email text default null,
  p_notes text default null
)
returns public.customers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.customers;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_name is not null and v_name is null then
    raise exception 'Customer name cannot be blank' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then
    raise exception 'Invalid email address' using errcode = '22023';
  end if;

  update public.customers as c
     set name       = coalesce(v_name, c.name),
         name_ar    = coalesce(nullif(btrim(coalesce(p_name_ar, '')), ''), c.name_ar),
         vat_number = coalesce(nullif(btrim(coalesce(p_vat_number, '')), ''), c.vat_number),
         address    = coalesce(nullif(btrim(coalesce(p_address, '')), ''), c.address),
         phone      = coalesce(nullif(btrim(coalesce(p_phone, '')), ''), c.phone),
         email      = coalesce(v_email, c.email),
         notes      = coalesce(p_notes, c.notes)
   where c.id = p_id
  returning c.* into v_result;
  if not found then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Atomic invoice creation
--    One transaction: lock sequence -> number -> document -> lines -> stock.
--    Any failure rolls all of it back, including the sequence increment.
-- -----------------------------------------------------------------------------
create or replace function public.create_invoice(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_issue boolean default true,
  p_due_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
  v_line jsonb;
  v_index integer;
  v_line_count integer;
  v_product_id uuid;
  v_quantity numeric;
  v_price numeric;
  v_line_discount numeric;
  v_vat_rate numeric;
  v_net numeric;
  v_total_net numeric := 0;
  v_allocated numeric := 0;
  v_allocation numeric;
  v_line_net numeric;
  v_line_vat numeric;
  v_line_total numeric;
  v_subtotal numeric := 0;
  v_discount_total numeric := 0;
  v_vat_total numeric := 0;
  v_total numeric := 0;
  v_available integer;
  v_allow_negative boolean;
  v_number text;
  v_next bigint;
  v_document_id uuid;
  v_default_vat numeric;
  v_currency text;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_lines), '') <> 'array' then
    raise exception 'Lines must be an array' using errcode = '22023';
  end if;
  v_line_count := jsonb_array_length(p_lines);
  if v_line_count = 0 then
    raise exception 'An invoice needs at least one line' using errcode = '22023';
  end if;

  select c.* into v_customer from public.customers as c where c.id = p_customer_id;
  if not found then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  if p_discount is null or p_discount < 0 then
    raise exception 'Discount cannot be negative' using errcode = '22023';
  end if;

  select s.vat_rate, s.currency, s.allow_negative_stock
    into v_default_vat, v_currency, v_allow_negative
    from public.settings as s where s.id limit 1;

  -- Validate all lines first and compute the taxable base.
  for v_index in 0 .. v_line_count - 1 loop
    v_line := p_lines -> v_index;
    v_product_id := nullif(btrim(coalesce(v_line ->> 'product_id', '')), '')::uuid;
    v_quantity := (v_line ->> 'quantity')::numeric;
    v_price := (v_line ->> 'unit_price')::numeric;
    v_line_discount := coalesce((v_line ->> 'discount')::numeric, 0);
    v_vat_rate := coalesce((v_line ->> 'vat_rate')::numeric, v_default_vat);

    if v_product_id is null or v_quantity is null or v_quantity <= 0
       or v_quantity <> floor(v_quantity)
       or v_price is null or v_price < 0 or v_line_discount < 0
       or v_vat_rate is null or v_vat_rate < 0 or v_vat_rate > 100 then
      raise exception 'Invalid invoice line' using errcode = '22023';
    end if;
    v_net := v_quantity * v_price - v_line_discount;
    if v_net < 0 then
      raise exception 'Line discount exceeds the line value' using errcode = '22023';
    end if;
    v_total_net := v_total_net + v_net;
  end loop;

  if p_discount > v_total_net then
    raise exception 'Invoice discount exceeds the invoice value' using errcode = '22023';
  end if;

  -- Lock every product in a deterministic order so concurrent invoices cannot
  -- deadlock by locking the same products in different orders.
  for v_product_id in
    select distinct nullif(btrim(coalesce(line ->> 'product_id', '')), '')::uuid
      from jsonb_array_elements(p_lines) as lines(line)
     order by 1
  loop
    select p.quantity into v_available
      from public.products as p where p.id = v_product_id for update;
    if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  end loop;

  -- Number assignment: the row lock serialises all creators and rollback
  -- restores the counter, so numbers are unique and gap-free.
  select seq.next_number into v_next
    from public.number_sequences as seq where seq.doc_type = 'invoice' for update;
  update public.number_sequences as seq
     set next_number = v_next + 1
   where seq.doc_type = 'invoice';
  v_number := public.format_document_number('invoice'::public.document_type, v_next);

  insert into public.documents
    (type, number, status, customer_id, issue_date, due_date, currency,
     notes, terms, created_by)
  values
    ('invoice', v_number, case when p_issue then 'issued' else 'draft' end,
     p_customer_id, current_date, p_due_date, v_currency,
     nullif(btrim(coalesce(p_notes, '')), ''),
     coalesce(nullif(btrim(coalesce(p_terms, '')), ''), (select terms from public.settings where id)),
     auth.uid())
  returning id into v_document_id;

  -- Second pass with the locks held: allocate the invoice discount exactly,
  -- then write snapshots and (when issuing) the matching stock movements.
  for v_index in 0 .. v_line_count - 1 loop
    v_line := p_lines -> v_index;
    v_product_id := nullif(btrim(coalesce(v_line ->> 'product_id', '')), '')::uuid;
    v_quantity := (v_line ->> 'quantity')::numeric;
    v_price := (v_line ->> 'unit_price')::numeric;
    v_line_discount := coalesce((v_line ->> 'discount')::numeric, 0);
    v_vat_rate := coalesce((v_line ->> 'vat_rate')::numeric, v_default_vat);
    v_net := v_quantity * v_price - v_line_discount;

    if v_index = v_line_count - 1 then
      v_allocation := p_discount - v_allocated;
    else
      v_allocation := round(p_discount * v_net / nullif(v_total_net, 0), 2);
      v_allocated := v_allocated + v_allocation;
    end if;

    v_line_net := v_net - v_allocation;
    v_line_vat := round(v_line_net * v_vat_rate / 100, 2);
    v_line_total := v_line_net + v_line_vat;

    insert into public.document_lines
      (document_id, product_id, description, quantity, unit_price, discount, vat_rate, line_total)
    values
      (v_document_id, v_product_id,
       coalesce(nullif(btrim(coalesce(v_line ->> 'description', '')), ''),
                (select name from public.products where id = v_product_id)),
       v_quantity, v_price, v_line_discount, v_vat_rate, v_line_total);

    if p_issue then
      select p.quantity into v_available from public.products as p where p.id = v_product_id;
      if v_available < v_quantity and not coalesce(v_allow_negative, false) then
        raise exception 'Insufficient stock for %', v_product_id using errcode = '23514';
      end if;
      insert into public.stock_movements
        (product_id, change, type, reference, note, user_id)
      values
        (v_product_id, -v_quantity::integer, 'sale', v_number, 'Invoice ' || v_number, auth.uid());
    end if;

    v_subtotal := v_subtotal + v_quantity * v_price;
    v_discount_total := v_discount_total + v_line_discount;
    v_vat_total := v_vat_total + v_line_vat;
    v_total := v_total + v_line_total;
  end loop;

  v_discount_total := v_discount_total + p_discount;
  update public.documents as d
     set subtotal = v_subtotal,
         discount = v_discount_total,
         vat_amount = v_vat_total,
         total = v_total
   where d.id = v_document_id;

  return jsonb_build_object('id', v_document_id, 'number', v_number);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Lifecycle: issue, void, credit note, payments, delivery
-- -----------------------------------------------------------------------------
create or replace function public.issue_invoice(p_id uuid)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_line record;
  v_available integer;
  v_allow_negative boolean;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.status <> 'draft' or v_document.type <> 'invoice' then
    raise exception 'Only draft invoices can be issued' using errcode = '23514';
  end if;
  select s.allow_negative_stock into v_allow_negative from public.settings as s where s.id limit 1;

  for v_line in
    select l.product_id, l.quantity
      from public.document_lines as l where l.document_id = p_id
     order by l.product_id
  loop
    if v_line.quantity <> floor(v_line.quantity) then
      raise exception 'Invalid invoice line quantity' using errcode = '22023';
    end if;
    select p.quantity into v_available from public.products as p
     where p.id = v_line.product_id for update;
    if v_available < v_line.quantity and not coalesce(v_allow_negative, false) then
      raise exception 'Insufficient stock' using errcode = '23514';
    end if;
    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (v_line.product_id, -v_line.quantity::integer, 'sale', v_document.number,
       'Invoice ' || v_document.number, auth.uid());
  end loop;

  update public.documents as d
     set status = 'issued', issue_date = current_date
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

create or replace function public.void_invoice(p_id uuid, p_reason text)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_line record;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' or v_document.status not in ('issued', 'paid', 'part_paid') then
    raise exception 'This invoice cannot be voided' using errcode = '23514';
  end if;

  -- Stock was deducted when the invoice was issued; put it back.
  for v_line in
    select l.product_id, l.quantity from public.document_lines as l
     where l.document_id = p_id order by l.product_id
  loop
    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (v_line.product_id, v_line.quantity::integer, 'return',
       'void:' || v_document.number, btrim(p_reason), auth.uid());
  end loop;

  update public.documents as d
     set status = 'void', notes = coalesce(d.notes, '') || E'\nVoided: ' || btrim(p_reason)
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

create or replace function public.create_credit_note(
  p_invoice_id uuid,
  p_lines jsonb,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.documents;
  v_item jsonb;
  v_line record;
  v_index integer;
  v_count integer;
  v_line_id uuid;
  v_quantity numeric;
  v_next bigint;
  v_number text;
  v_credit_id uuid;
  v_total numeric := 0;
  v_vat_total numeric := 0;
  v_line_vat numeric;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_lines), '') <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'At least one line is required' using errcode = '22023';
  end if;

  select d.* into v_invoice from public.documents as d where d.id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
  if v_invoice.type <> 'invoice' or v_invoice.status not in ('issued', 'paid', 'part_paid') then
    raise exception 'Credit notes require an issued invoice' using errcode = '23514';
  end if;

  select seq.next_number into v_next
    from public.number_sequences as seq where seq.doc_type = 'credit_note' for update;
  update public.number_sequences as seq
     set next_number = v_next + 1 where seq.doc_type = 'credit_note';
  v_number := public.format_document_number('credit_note'::public.document_type, v_next);

  insert into public.documents
    (type, number, status, customer_id, original_document_id, issue_date, currency,
     notes, terms, created_by)
  values
    ('credit_note', v_number, 'issued', v_invoice.customer_id, v_invoice.id,
     current_date, v_invoice.currency, btrim(p_reason), v_invoice.terms, auth.uid())
  returning id into v_credit_id;

  v_count := jsonb_array_length(p_lines);
  for v_index in 0 .. v_count - 1 loop
    v_item := p_lines -> v_index;
    v_line_id := nullif(btrim(coalesce(v_item ->> 'line_id', '')), '')::uuid;
    v_quantity := (v_item ->> 'quantity')::numeric;
    if v_line_id is null or v_quantity is null or v_quantity <= 0
       or v_quantity <> floor(v_quantity) then
      raise exception 'Invalid credit note line' using errcode = '22023';
    end if;
    select l.* into v_line from public.document_lines as l
     where l.id = v_line_id and l.document_id = p_invoice_id;
    if not found or v_quantity > v_line.quantity then
      raise exception 'Credit quantity exceeds the invoiced quantity' using errcode = '23514';
    end if;

    insert into public.document_lines
      (document_id, product_id, description, quantity, unit_price, discount, vat_rate, line_total)
    values
      (v_credit_id, v_line.product_id, 'Credit: ' || v_line.description, v_quantity,
       v_line.unit_price, 0, v_line.vat_rate,
       round(v_quantity * v_line.unit_price * (1 + v_line.vat_rate / 100), 2));

    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (v_line.product_id, v_quantity::integer, 'return', v_number,
       'Credit note ' || v_number, auth.uid());

    v_line_vat := round(v_quantity * v_line.unit_price * v_line.vat_rate / 100, 2);
    v_vat_total := v_vat_total + v_line_vat;
    v_total := v_total + v_quantity * v_line.unit_price + v_line_vat;
  end loop;

  update public.documents as d
     set subtotal = v_total - v_vat_total, discount = 0,
         vat_amount = v_vat_total, total = v_total
   where d.id = v_credit_id;

  return jsonb_build_object('id', v_credit_id, 'number', v_number);
end;
$$;

create or replace function public.record_payment(
  p_document_id uuid,
  p_amount numeric,
  p_method public.payment_method,
  p_reference text default null
)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_paid numeric;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment must be positive' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_document_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' or v_document.status not in ('issued', 'paid', 'part_paid') then
    raise exception 'Payments require an issued invoice' using errcode = '23514';
  end if;

  insert into public.payments (document_id, amount, method, reference, created_by)
  values (p_document_id, p_amount, p_method,
          nullif(btrim(coalesce(p_reference, '')), ''), auth.uid());

  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = p_document_id;

  update public.documents as d
     set status = case when v_paid >= d.total then 'paid' else 'part_paid' end
   where d.id = p_document_id
  returning d.* into v_document;
  return v_document;
end;
$$;

create or replace function public.update_delivery(
  p_document_id uuid,
  p_status public.delivery_status,
  p_delivered_at timestamptz default null,
  p_remarks text default null
)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_document_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' then
    raise exception 'Delivery is only tracked for invoices' using errcode = '23514';
  end if;

  update public.documents as d
     set delivery_status = p_status,
         delivered_at = case when p_status = 'delivered' then coalesce(p_delivered_at, now()) else null end,
         delivery_remarks = nullif(btrim(coalesce(p_remarks, '')), '')
   where d.id = p_document_id
  returning d.* into v_document;
  return v_document;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Read models
-- -----------------------------------------------------------------------------
create or replace function public.get_documents(
  p_type public.document_type default null,
  p_status public.document_status default null,
  p_customer_id uuid default null,
  p_search text default '',
  p_from date default null,
  p_to date default null,
  p_min_amount numeric default null,
  p_max_amount numeric default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_items jsonb;
  v_count bigint;
  v_amount numeric;
  v_search text := trim(coalesce(p_search, ''));
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 500);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  with filtered as (
    select d.id, d.type, d.number, d.status, d.issue_date, d.total,
           d.delivery_status, d.customer_id,
           coalesce(c.name, '') as customer_name,
           coalesce(c.name_ar, '') as customer_name_ar
      from public.documents as d
      join public.customers as c on c.id = d.customer_id
     where (p_type is null or d.type = p_type)
       and (p_status is null or d.status = p_status)
       and (p_customer_id is null or d.customer_id = p_customer_id)
       and (v_search = '' or d.number ilike '%' || v_search || '%'
            or c.name ilike '%' || v_search || '%')
       and (p_from is null or d.issue_date >= p_from)
       and (p_to is null or d.issue_date <= p_to)
       and (p_min_amount is null or d.total >= p_min_amount)
       and (p_max_amount is null or d.total <= p_max_amount)
  ),
  paged as (
    select f.*, count(*) over () as total_count,
           sum(f.total) over () as total_amount
      from filtered as f
     order by f.issue_date desc, f.number desc
     limit v_limit offset v_offset
  )
  select coalesce(max(total_count), 0),
         coalesce(max(total_amount), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'type', type, 'number', number, 'status', status,
           'issue_date', issue_date, 'total', total,
           'delivery_status', delivery_status,
           'customer_name', customer_name, 'customer_name_ar', customer_name_ar
         ) order by issue_date desc, number desc), '[]'::jsonb)
    into v_count, v_amount, v_items
    from paged;

  return jsonb_build_object(
    'count', v_count,
    'items', v_items,
    'totals', jsonb_build_object('amount', v_amount)
  );
end;
$$;

create or replace function public.get_document(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'document', to_jsonb(d),
    'customer', to_jsonb(c),
    'lines', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at, l.id)
        from public.document_lines as l where l.document_id = d.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(to_jsonb(pay) order by pay.paid_at)
        from public.payments as pay where pay.document_id = d.id
    ), '[]'::jsonb)
  ) into v_result
  from public.documents as d
  join public.customers as c on c.id = d.customer_id
  where d.id = p_id;

  return v_result;
end;
$$;

create or replace function public.get_customers(p_search text default '')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'name', c.name, 'name_ar', c.name_ar,
           'vat_number', c.vat_number, 'phone', c.phone, 'email', c.email
         ) order by c.name), '[]'::jsonb)
  from public.customers as c
   where public.is_active_user()
     and (trim(coalesce(p_search, '')) = ''
          or c.name ilike '%' || trim(p_search) || '%'
          or coalesce(c.vat_number, '') ilike '%' || trim(p_search) || '%');
$$;

-- -----------------------------------------------------------------------------
-- 7. Grants and RLS
-- -----------------------------------------------------------------------------
revoke all on public.customers from anon, authenticated;
revoke all on public.documents from anon, authenticated;
revoke all on public.document_lines from anon, authenticated;
revoke all on public.payments from anon, authenticated;
revoke all on public.number_sequences from anon, authenticated;

grant select on public.customers to authenticated;
grant select on public.documents to authenticated;
grant select on public.document_lines to authenticated;
grant select on public.payments to authenticated;

alter table public.customers enable row level security;
alter table public.documents enable row level security;
alter table public.document_lines enable row level security;
alter table public.payments enable row level security;
alter table public.number_sequences enable row level security;

drop policy if exists "customers_select_active" on public.customers;
create policy "customers_select_active" on public.customers
  for select to authenticated using (public.is_active_user());
drop policy if exists "documents_select_active" on public.documents;
create policy "documents_select_active" on public.documents
  for select to authenticated using (public.is_active_user());
drop policy if exists "document_lines_select_active" on public.document_lines;
create policy "document_lines_select_active" on public.document_lines
  for select to authenticated using (public.is_active_user());
drop policy if exists "payments_select_active" on public.payments;
create policy "payments_select_active" on public.payments
  for select to authenticated using (public.is_active_user());

revoke all on function public.format_document_number(public.document_type, bigint) from public;
revoke all on function public.create_customer(text, text, text, text, text, text, text) from public;
revoke all on function public.update_customer(uuid, text, text, text, text, text, text, text) from public;
revoke all on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date) from public;
revoke all on function public.issue_invoice(uuid) from public;
revoke all on function public.void_invoice(uuid, text) from public;
revoke all on function public.create_credit_note(uuid, jsonb, text) from public;
revoke all on function public.record_payment(uuid, numeric, public.payment_method, text) from public;
revoke all on function public.update_delivery(uuid, public.delivery_status, timestamptz, text) from public;
revoke all on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) from public;
revoke all on function public.get_document(uuid) from public;
revoke all on function public.get_customers(text) from public;
revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean) from public;

grant execute on function public.format_document_number(public.document_type, bigint) to authenticated;
grant execute on function public.create_customer(text, text, text, text, text, text, text) to authenticated;
grant execute on function public.update_customer(uuid, text, text, text, text, text, text, text) to authenticated;
grant execute on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date) to authenticated;
grant execute on function public.issue_invoice(uuid) to authenticated;
grant execute on function public.void_invoice(uuid, text) to authenticated;
grant execute on function public.create_credit_note(uuid, jsonb, text) to authenticated;
grant execute on function public.record_payment(uuid, numeric, public.payment_method, text) to authenticated;
grant execute on function public.update_delivery(uuid, public.delivery_status, timestamptz, text) to authenticated;
grant execute on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) to authenticated;
grant execute on function public.get_document(uuid) to authenticated;
grant execute on function public.get_customers(text) to authenticated;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean) to authenticated;

revoke all on function public.audit_document_changes() from public;

commit;


-- ===== supabase/migrations/0005_quotations.sql =====
-- =============================================================================
-- Quotations - separate numbering, lifecycle, revisions, conversion, snapshots.
-- Requires 0001-0004.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Additional document link and immutable snapshots
-- -----------------------------------------------------------------------------
alter table public.documents
  add column if not exists parent_document_id uuid references public.documents (id) on delete restrict;

create table if not exists public.document_snapshots (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  data        jsonb not null,
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users (id) on delete set null
);
create index if not exists document_snapshots_document_idx
  on public.document_snapshots (document_id, created_at desc);

create or replace function public.save_document_snapshot(
  p_document_id uuid,
  p_data jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_data), '') <> 'object' then
    raise exception 'Snapshot data must be an object' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_document_id;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type not in ('quotation', 'invoice') then
    raise exception 'Snapshots are only for invoices and quotations' using errcode = '23514';
  end if;

  insert into public.document_snapshots (document_id, data, created_by)
  values (p_document_id, p_data, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.get_document_snapshot(p_document_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select s.data
  from public.document_snapshots as s
  where s.document_id = p_document_id
    and public.is_active_user()
  order by s.created_at desc, s.id desc
  limit 1;
$$;

-- -----------------------------------------------------------------------------
-- 2. Quotation creation and lifecycle
-- -----------------------------------------------------------------------------
create or replace function public.create_quotation(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line jsonb;
  v_index integer;
  v_count integer;
  v_product_id uuid;
  v_quantity numeric;
  v_price numeric;
  v_discount numeric;
  v_vat_rate numeric;
  v_net numeric;
  v_total_net numeric := 0;
  v_allocated numeric := 0;
  v_allocation numeric;
  v_line_net numeric;
  v_line_vat numeric;
  v_default_vat numeric;
  v_currency text;
  v_valid_days integer;
  v_valid_until date;
  v_subtotal numeric := 0;
  v_discount_total numeric := 0;
  v_vat_total numeric := 0;
  v_total numeric := 0;
  v_next bigint;
  v_number text;
  v_document_id uuid;
  v_description text;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_lines), '') <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'A quotation needs at least one line' using errcode = '22023';
  end if;
  if not exists (select 1 from public.customers as c where c.id = p_customer_id) then
    raise exception 'Customer not found' using errcode = 'P0002';
  end if;
  if p_discount is null or p_discount < 0 then
    raise exception 'Discount cannot be negative' using errcode = '22023';
  end if;
  if p_version is null or p_version < 1 then
    raise exception 'Invalid version' using errcode = '22023';
  end if;

  select s.vat_rate, s.currency, s.quotation_validity_days
    into v_default_vat, v_currency, v_valid_days
    from public.settings as s where s.id limit 1;
  v_valid_until := coalesce(p_valid_until, current_date + coalesce(v_valid_days, 15));

  v_count := jsonb_array_length(p_lines);
  for v_index in 0 .. v_count - 1 loop
    v_line := p_lines -> v_index;
    v_product_id := nullif(btrim(coalesce(v_line ->> 'product_id', '')), '')::uuid;
    v_quantity := (v_line ->> 'quantity')::numeric;
    v_price := (v_line ->> 'unit_price')::numeric;
    v_discount := coalesce((v_line ->> 'discount')::numeric, 0);
    v_vat_rate := coalesce((v_line ->> 'vat_rate')::numeric, v_default_vat);

    if v_product_id is null or v_quantity is null or v_quantity <= 0
       or v_quantity <> floor(v_quantity) or v_price is null or v_price < 0
       or v_discount < 0 or v_vat_rate is null or v_vat_rate < 0 or v_vat_rate > 100 then
      raise exception 'Invalid quotation line' using errcode = '22023';
    end if;
    if not exists (select 1 from public.products as p where p.id = v_product_id and p.is_active) then
      raise exception 'Product not found' using errcode = 'P0002';
    end if;
    v_total_net := v_total_net + (v_quantity * v_price - v_discount);
  end loop;

  if p_discount > v_total_net then
    raise exception 'Discount exceeds the quotation value' using errcode = '22023';
  end if;

  select seq.next_number into v_next
    from public.number_sequences as seq where seq.doc_type = 'quotation' for update;
  update public.number_sequences as seq
     set next_number = v_next + 1 where seq.doc_type = 'quotation';
  v_number := public.format_document_number('quotation'::public.document_type, v_next);

  insert into public.documents
    (type, number, status, customer_id, parent_document_id, issue_date, valid_until,
     currency, notes, terms, version, created_by)
  values
    ('quotation', v_number, 'draft', p_customer_id, p_parent_id, current_date, v_valid_until,
     v_currency,
     nullif(btrim(coalesce(p_notes, '')), ''),
     coalesce(nullif(btrim(coalesce(p_terms, '')), ''), (select terms from public.settings where id)),
     p_version, auth.uid())
  returning id into v_document_id;

  for v_index in 0 .. v_count - 1 loop
    v_line := p_lines -> v_index;
    v_product_id := (v_line ->> 'product_id')::uuid;
    v_quantity := (v_line ->> 'quantity')::numeric;
    v_price := (v_line ->> 'unit_price')::numeric;
    v_discount := coalesce((v_line ->> 'discount')::numeric, 0);
    v_vat_rate := coalesce((v_line ->> 'vat_rate')::numeric, v_default_vat);
    v_net := v_quantity * v_price - v_discount;

    if v_index = v_count - 1 then
      v_allocation := p_discount - v_allocated;
    else
      v_allocation := round(p_discount * v_net / nullif(v_total_net, 0), 2);
      v_allocated := v_allocated + v_allocation;
    end if;

    v_line_net := round(v_net - v_allocation, 2);
    v_line_vat := round(v_line_net * v_vat_rate / 100, 2);
    v_description := coalesce(
      nullif(btrim(coalesce(v_line ->> 'description', '')), ''),
      (select name from public.products where id = v_product_id)
    );

    insert into public.document_lines
      (document_id, product_id, description, quantity, unit_price, discount, vat_rate, line_total)
    values
      (v_document_id, v_product_id, v_description, v_quantity, v_price,
       v_discount, v_vat_rate, v_line_net + v_line_vat);

    v_subtotal := v_subtotal + v_quantity * v_price;
    v_discount_total := v_discount_total + v_discount;
    v_vat_total := v_vat_total + v_line_vat;
    v_total := v_total + v_line_net + v_line_vat;
  end loop;

  update public.documents as d
     set subtotal = round(v_subtotal, 2),
         discount = round(v_discount_total + p_discount, 2),
         vat_amount = round(v_vat_total, 2),
         total = round(v_total, 2)
   where d.id = v_document_id;

  return jsonb_build_object('id', v_document_id, 'number', v_number);
end;
$$;

create or replace function public.duplicate_quotation(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.documents;
  v_lines jsonb;
  v_result jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_source from public.documents as d where d.id = p_id;
  if not found or v_source.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', l.product_id,
           'description', l.description,
           'quantity', l.quantity,
           'unit_price', l.unit_price,
           'discount', l.discount,
           'vat_rate', l.vat_rate
         ) order by l.created_at, l.id), '[]'::jsonb)
    into v_lines
    from public.document_lines as l where l.document_id = p_id;

  v_result := public.create_quotation(
    p_customer_id => v_source.customer_id,
    p_lines => v_lines,
    p_discount => greatest(v_source.discount - (
      select coalesce(sum(l.discount), 0) from public.document_lines as l
       where l.document_id = p_id
    ), 0),
    p_notes => v_source.notes,
    p_terms => v_source.terms,
    p_valid_until => v_source.valid_until,
    p_parent_id => v_source.id,
    p_version => 1
  );
  return v_result;
end;
$$;

create or replace function public.revise_quotation(
  p_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.documents;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_source from public.documents as d where d.id = p_id;
  if not found or v_source.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;

  return public.create_quotation(
    p_customer_id => v_source.customer_id,
    p_lines => p_lines,
    p_discount => p_discount,
    p_notes => p_notes,
    p_terms => p_terms,
    p_valid_until => p_valid_until,
    p_parent_id => v_source.id,
    p_version => v_source.version + 1
  );
end;
$$;

create or replace function public.set_quotation_status(
  p_id uuid,
  p_status public.document_status
)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_status not in ('draft', 'sent', 'accepted', 'rejected', 'expired') then
    raise exception 'Invalid quotation status' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_document.status = 'void' then
    raise exception 'Void quotations cannot change status' using errcode = '23514';
  end if;

  if not (
    (v_document.status = 'draft' and p_status = 'sent')
    or (v_document.status = 'sent' and p_status in ('accepted', 'rejected', 'expired', 'draft'))
    or (v_document.status in ('accepted', 'rejected', 'expired') and p_status in ('sent', 'draft'))
    or p_status = v_document.status
  ) then
    raise exception 'Invalid status transition' using errcode = '23514';
  end if;

  update public.documents as d
     set status = p_status
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

-- Convert to a draft invoice: reuses the atomic invoice function, then links
-- the invoice back to the quotation and marks the quotation accepted.
create or replace function public.convert_quotation_to_invoice(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quotation public.documents;
  v_lines jsonb;
  v_result jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_quotation from public.documents as d where d.id = p_id for update;
  if not found or v_quotation.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_quotation.status not in ('draft', 'sent', 'accepted') then
    raise exception 'This quotation cannot be converted' using errcode = '23514';
  end if;
  if exists (select 1 from public.documents as d where d.parent_document_id = p_id
              and d.type = 'invoice') then
    raise exception 'This quotation already has an invoice' using errcode = '23514';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', l.product_id,
           'description', l.description,
           'quantity', l.quantity,
           'unit_price', l.unit_price,
           'discount', l.discount,
           'vat_rate', l.vat_rate
         ) order by l.created_at, l.id), '[]'::jsonb)
    into v_lines
    from public.document_lines as l where l.document_id = p_id;

  v_result := public.create_invoice(
    p_customer_id => v_quotation.customer_id,
    p_lines => v_lines,
    p_discount => greatest(v_quotation.discount - (
      select coalesce(sum(l.discount), 0) from public.document_lines as l
       where l.document_id = p_id
    ), 0),
    p_notes => v_quotation.notes,
    p_terms => v_quotation.terms,
    p_issue => false
  );

  update public.documents as d
     set parent_document_id = p_id
   where d.id = (v_result ->> 'id')::uuid;
  update public.documents as d
     set status = 'accepted'
   where d.id = p_id;

  return v_result;
end;
$$;

-- Company logo path is stored in settings; extend the settings RPC cleanly.
drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean
);
drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text
);

create or replace function public.admin_update_settings(
  p_low_stock_threshold     integer default null,
  p_vat_rate                numeric default null,
  p_currency                text default null,
  p_company_name            text default null,
  p_company_name_ar         text default null,
  p_address                 text default null,
  p_vat_number              text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms                   text default null,
  p_allow_negative_stock    boolean default null,
  p_zatca_enabled           boolean default null,
  p_logo_path               text default null,
  p_bank_details            text default null
)
returns public.settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.settings;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_low_stock_threshold is not null and p_low_stock_threshold < 0 then
    raise exception 'Low-stock threshold cannot be negative' using errcode = '22023';
  end if;
  if p_vat_rate is not null and (p_vat_rate < 0 or p_vat_rate > 100) then
    raise exception 'VAT rate must be between 0 and 100' using errcode = '22023';
  end if;
  if p_quotation_validity_days is not null and p_quotation_validity_days <= 0 then
    raise exception 'Validity must be at least one day' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold     = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate                = coalesce(p_vat_rate, s.vat_rate),
         currency                = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name            = coalesce(p_company_name, s.company_name),
         company_name_ar         = coalesce(p_company_name_ar, s.company_name_ar),
         address                 = coalesce(p_address, s.address),
         vat_number              = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms                   = coalesce(p_terms, s.terms),
         allow_negative_stock    = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled           = coalesce(p_zatca_enabled, s.zatca_enabled),
         logo_path               = case when p_logo_path = '' then null
                                        else coalesce(p_logo_path, s.logo_path) end,
         bank_details            = coalesce(p_bank_details, s.bank_details)
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Include version/validity in the document list
-- -----------------------------------------------------------------------------
create or replace function public.get_documents(
  p_type public.document_type default null,
  p_status public.document_status default null,
  p_customer_id uuid default null,
  p_search text default '',
  p_from date default null,
  p_to date default null,
  p_min_amount numeric default null,
  p_max_amount numeric default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_items jsonb;
  v_count bigint;
  v_amount numeric;
  v_search text := trim(coalesce(p_search, ''));
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 500);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  with filtered as (
    select d.id, d.type, d.number, d.status, d.issue_date, d.total,
           d.delivery_status, d.customer_id, d.version, d.valid_until,
           d.parent_document_id,
           coalesce(c.name, '') as customer_name,
           coalesce(c.name_ar, '') as customer_name_ar
      from public.documents as d
      join public.customers as c on c.id = d.customer_id
     where (p_type is null or d.type = p_type)
       and (p_status is null or d.status = p_status)
       and (p_customer_id is null or d.customer_id = p_customer_id)
       and (v_search = '' or d.number ilike '%' || v_search || '%'
            or c.name ilike '%' || v_search || '%')
       and (p_from is null or d.issue_date >= p_from)
       and (p_to is null or d.issue_date <= p_to)
       and (p_min_amount is null or d.total >= p_min_amount)
       and (p_max_amount is null or d.total <= p_max_amount)
  ),
  paged as (
    select f.*, count(*) over () as total_count,
           sum(f.total) over () as total_amount
      from filtered as f
     order by f.issue_date desc, f.number desc
     limit v_limit offset v_offset
  )
  select coalesce(max(total_count), 0),
         coalesce(max(total_amount), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'type', type, 'number', number, 'status', status,
           'issue_date', issue_date, 'total', total,
           'delivery_status', delivery_status,
           'version', version, 'valid_until', valid_until,
           'parent_document_id', parent_document_id,
           'customer_name', customer_name, 'customer_name_ar', customer_name_ar
         ) order by issue_date desc, number desc), '[]'::jsonb)
    into v_count, v_amount, v_items
    from paged;

  return jsonb_build_object(
    'count', v_count,
    'items', v_items,
    'totals', jsonb_build_object('amount', v_amount)
  );
end;
$$;

-- Company logo storage for printed documents.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'company-assets',
  'company-assets',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
   set public = excluded.public,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "company_assets_read" on storage.objects;
create policy "company_assets_read"
  on storage.objects for select to authenticated
  using (bucket_id = 'company-assets' and public.is_active_user());

drop policy if exists "company_assets_write" on storage.objects;
create policy "company_assets_write"
  on storage.objects for all to authenticated
  using (bucket_id = 'company-assets' and public.has_role('admin'::public.user_role))
  with check (bucket_id = 'company-assets' and public.has_role('admin'::public.user_role));

-- -----------------------------------------------------------------------------
-- 4. Grants and RLS
-- -----------------------------------------------------------------------------
revoke all on public.document_snapshots from anon, authenticated;
grant select on public.document_snapshots to authenticated;
alter table public.document_snapshots enable row level security;

drop policy if exists "document_snapshots_select_active" on public.document_snapshots;
create policy "document_snapshots_select_active"
  on public.document_snapshots for select to authenticated
  using (public.is_active_user());

revoke all on function public.save_document_snapshot(uuid, jsonb) from public;
revoke all on function public.get_document_snapshot(uuid) from public;
revoke all on function public.create_quotation(uuid, jsonb, numeric, text, text, date, uuid, integer) from public;
revoke all on function public.duplicate_quotation(uuid) from public;
revoke all on function public.revise_quotation(uuid, jsonb, numeric, text, text, date) from public;
revoke all on function public.set_quotation_status(uuid, public.document_status) from public;
revoke all on function public.convert_quotation_to_invoice(uuid) from public;

grant execute on function public.save_document_snapshot(uuid, jsonb) to authenticated;
grant execute on function public.get_document_snapshot(uuid) to authenticated;
grant execute on function public.create_quotation(uuid, jsonb, numeric, text, text, date, uuid, integer) to authenticated;
grant execute on function public.duplicate_quotation(uuid) to authenticated;
grant execute on function public.revise_quotation(uuid, jsonb, numeric, text, text, date) to authenticated;
grant execute on function public.set_quotation_status(uuid, public.document_status) to authenticated;
grant execute on function public.convert_quotation_to_invoice(uuid) to authenticated;

revoke all on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) from public;
grant execute on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) to authenticated;

revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text) from public;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text) to authenticated;

commit;


-- ===== supabase/migrations/0006_analytics.sql =====
-- =============================================================================
-- Analytics - all figures aggregated in Postgres, one response for every chart.
-- Requires 0001-0005.
-- =============================================================================

begin;

create or replace function public.get_analytics_categories()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(c.category order by c.category), '[]'::jsonb)
  from (
    select distinct btrim(p.category) as category
      from public.products as p
     where p.is_active
       and public.is_active_user()
       and p.category is not null
       and btrim(p.category) <> ''
  ) as c;
$$;

create or replace function public.get_analytics(
  p_from date default null,
  p_to date default null,
  p_brand text default null,
  p_category text default null,
  p_period text default 'month',
  p_dead_days integer default 90
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from date := coalesce(p_from, date '2000-01-01');
  v_to date := coalesce(p_to, current_date);
  v_brand text := nullif(btrim(coalesce(p_brand, '')), '');
  v_category text := nullif(btrim(coalesce(p_category, '')), '');
  v_period text := case when lower(coalesce(p_period, 'month')) = 'day' then 'day' else 'month' end;
  v_dead_days integer := least(greatest(coalesce(p_dead_days, 90), 1), 3650);
  v_threshold integer;
  v_result jsonb;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_to < v_from then
    raise exception 'The end date must not be before the start date' using errcode = '22023';
  end if;

  select s.low_stock_threshold into v_threshold from public.settings as s where s.id limit 1;

  v_result := jsonb_build_object(
    'filters', jsonb_build_object(
      'from', v_from, 'to', v_to, 'brand', v_brand, 'category', v_category,
      'period', v_period, 'deadDays', v_dead_days
    ),

    -- Pieces and value by brand.
    'piecesByBrand', (
      select coalesce(jsonb_agg(item order by item ->> 'brand'), '[]'::jsonb)
      from (
        select jsonb_build_object(
                 'brand', btrim(p.brand),
                 'pieces', sum(p.quantity)::bigint,
                 'value', round(sum(p.quantity * coalesce(p.unit_price, 0)), 2)
               ) as item
          from public.products as p
         where p.is_active
           and (v_brand is null or btrim(p.brand) = v_brand)
           and (v_category is null or coalesce(p.category, '') = v_category)
         group by btrim(p.brand)
      ) as by_brand
    ),

    'valueByBrand', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'brand', item ->> 'brand', 'value', (item ->> 'value')::numeric
             ) order by (item ->> 'value')::numeric desc), '[]'::jsonb)
      from (
        select jsonb_build_object(
                 'brand', btrim(p.brand),
                 'value', round(sum(p.quantity * coalesce(p.unit_price, 0)), 2)
               ) as item
          from public.products as p
         where p.is_active
           and (v_brand is null or btrim(p.brand) = v_brand)
           and (v_category is null or coalesce(p.category, '') = v_category)
         group by btrim(p.brand)
      ) as by_brand
    ),

    'topProducts', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', id, 'name', name, 'brand', brand, 'value', value, 'pieces', pieces
             ) order by value desc, name), '[]'::jsonb)
      from (
        select p.id, p.name, btrim(p.brand) as brand,
               sum(p.quantity)::bigint as pieces,
               round(sum(p.quantity * coalesce(p.unit_price, 0)), 2) as value
          from public.products as p
         where p.is_active
           and (v_brand is null or btrim(p.brand) = v_brand)
           and (v_category is null or coalesce(p.category, '') = v_category)
         group by p.id, p.name, btrim(p.brand)
         order by sum(p.quantity * coalesce(p.unit_price, 0)) desc, p.name
         limit 10
      ) as top_products
    ),

    'stockHealth', (
      select jsonb_build_object(
        'out', count(*) filter (where p.quantity <= 0),
        'low', count(*) filter (where p.quantity > 0
                                 and p.quantity <= coalesce(p.reorder_level, v_threshold)),
        'ok', count(*) filter (where p.quantity > coalesce(p.reorder_level, v_threshold)),
        'noPrice', count(*) filter (where p.unit_price is null)
      )
      from public.products as p
     where p.is_active
       and (v_brand is null or btrim(p.brand) = v_brand)
       and (v_category is null or coalesce(p.category, '') = v_category)
    ),

    'movementsPerPeriod', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'period', to_char(period, case when v_period = 'day' then 'YYYY-MM-DD' else 'YYYY-MM' end),
               'incoming', incoming, 'outgoing', outgoing, 'net', net
             ) order by period), '[]'::jsonb)
      from (
        select date_trunc(v_period, m.created_at)::date as period,
               coalesce(sum(greatest(m.change, 0)), 0) as incoming,
               coalesce(sum(least(m.change, 0)), 0) as outgoing,
               coalesce(sum(m.change), 0) as net
          from public.stock_movements as m
          join public.products as p on p.id = m.product_id
         where m.created_at >= v_from
           and m.created_at < v_to + 1
           and (v_brand is null or btrim(p.brand) = v_brand)
           and (v_category is null or coalesce(p.category, '') = v_category)
         group by 1
      ) as by_period
    ),

    'salesPerMonth', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'month', to_char(month, 'YYYY-MM'), 'value', value
             ) order by month), '[]'::jsonb)
      from (
        select date_trunc('month', d.issue_date)::date as month,
               round(sum(d.total), 2) as value
          from public.documents as d
         where d.type = 'invoice'
           and d.status in ('issued', 'paid', 'part_paid')
           and d.issue_date between v_from and v_to
           and (
             v_brand is null and v_category is null
             or exists (
               select 1
                 from public.document_lines as l
                 join public.products as p on p.id = l.product_id
                where l.document_id = d.id
                  and (v_brand is null or btrim(p.brand) = v_brand)
                  and (v_category is null or coalesce(p.category, '') = v_category)
             )
           )
         group by 1
      ) as by_month
    ),

    'invoicesPerMonth', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'month', to_char(month, 'YYYY-MM'), 'count', document_count
             ) order by month), '[]'::jsonb)
      from (
        select date_trunc('month', d.issue_date)::date as month,
               count(*) as document_count
          from public.documents as d
         where d.type = 'invoice'
           and d.status in ('issued', 'paid', 'part_paid')
           and d.issue_date between v_from and v_to
           and (
             v_brand is null and v_category is null
             or exists (
               select 1
                 from public.document_lines as l
                 join public.products as p on p.id = l.product_id
                where l.document_id = d.id
                  and (v_brand is null or btrim(p.brand) = v_brand)
                  and (v_category is null or coalesce(p.category, '') = v_category)
             )
           )
         group by 1
      ) as by_month
    ),

    'topCustomers', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', id, 'name', name, 'value', value
             ) order by value desc, name), '[]'::jsonb)
      from (
        select c.id, coalesce(c.name_ar, c.name) as name, round(sum(d.total), 2) as value
          from public.documents as d
          join public.customers as c on c.id = d.customer_id
         where d.type = 'invoice'
           and d.status in ('issued', 'paid', 'part_paid')
           and d.issue_date between v_from and v_to
           and (
             v_brand is null and v_category is null
             or exists (
               select 1
                 from public.document_lines as l
                 join public.products as p on p.id = l.product_id
                where l.document_id = d.id
                  and (v_brand is null or btrim(p.brand) = v_brand)
                  and (v_category is null or coalesce(p.category, '') = v_category)
             )
           )
         group by c.id, coalesce(c.name_ar, c.name)
         order by sum(d.total) desc
         limit 10
      ) as by_customer
    ),

    'fastSlowMovers', (
      with sold as (
        select p.id,
               coalesce(nullif(btrim(p.name_ar), ''), p.name) as name,
               btrim(p.brand) as brand,
               coalesce(sum(l.quantity), 0) as units,
               round(coalesce(sum(l.quantity * l.unit_price * (1 + l.vat_rate / 100)), 0), 2) as revenue
          from public.products as p
          left join public.document_lines as l on l.product_id = p.id
          left join public.documents as d on d.id = l.document_id
             and d.type = 'invoice'
             and d.status in ('issued', 'paid', 'part_paid')
             and d.issue_date between v_from and v_to
         where p.is_active
           and (v_brand is null or btrim(p.brand) = v_brand)
           and (v_category is null or coalesce(p.category, '') = v_category)
         group by p.id, coalesce(nullif(btrim(p.name_ar), ''), p.name), btrim(p.brand)
      )
      select jsonb_build_object(
        'fast', (
          select coalesce(jsonb_agg(jsonb_build_object(
                   'id', id, 'name', name, 'brand', brand, 'units', units, 'revenue', revenue
                 ) order by units desc, name), '[]'::jsonb)
          from (select * from sold where units > 0 order by units desc limit 10) as f
        ),
        'slow', (
          select coalesce(jsonb_agg(jsonb_build_object(
                   'id', id, 'name', name, 'brand', brand, 'units', units, 'revenue', revenue
                 ) order by units asc, name), '[]'::jsonb)
          from (select * from sold order by units asc limit 10) as s
        )
      )
    ),

    'deadStock', (
      select jsonb_build_object(
        'count', count(*),
        'items', coalesce(jsonb_agg(jsonb_build_object(
          'id', id, 'name', name, 'brand', brand, 'quantity', quantity, 'value', value
        ) order by value desc), '[]'::jsonb)
      )
      from (
        select p.id,
               coalesce(nullif(btrim(p.name_ar), ''), p.name) as name,
               btrim(p.brand) as brand,
               p.quantity,
               round(p.quantity * coalesce(p.cost_price, p.unit_price, 0), 2) as value
          from public.products as p
         where p.is_active
           and (v_brand is null or btrim(p.brand) = v_brand)
           and (v_category is null or coalesce(p.category, '') = v_category)
           and not exists (
             select 1 from public.stock_movements as m
              where m.product_id = p.id
                and m.created_at >= now() - make_interval(days => v_dead_days)
           )
         order by p.quantity * coalesce(p.cost_price, p.unit_price, 0) desc
         limit 50
      ) as dead
    ),

    'totals', (
      select jsonb_build_object(
        'products', count(*),
        'pieces', coalesce(sum(quantity), 0),
        'value', round(coalesce(sum(quantity * coalesce(unit_price, 0)), 0), 2)
      )
      from public.products as p
     where p.is_active
       and (v_brand is null or btrim(p.brand) = v_brand)
       and (v_category is null or coalesce(p.category, '') = v_category)
    )
  );

  return v_result;
end;
$$;

revoke all on function public.get_analytics_categories() from public;
grant execute on function public.get_analytics_categories() to authenticated;

revoke all on function public.get_analytics(date, date, text, text, text, integer) from public;
grant execute on function public.get_analytics(date, date, text, text, text, integer) to authenticated;

commit;


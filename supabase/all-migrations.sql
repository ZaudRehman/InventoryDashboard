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
  line_total  numeric(14, 2) not null,
  created_at  timestamptz not null default now()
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


-- ===== supabase/migrations/0007_product_grid.sql =====
-- =============================================================================
-- Frontend product grid: admin-managed custom columns, single/batch create,
-- batch archive, and column merge. No runtime DDL; custom fields are JSONB.
-- Requires 0001-0006.
-- =============================================================================

begin;

alter table public.products
  add column if not exists custom_fields jsonb not null default '{}'::jsonb;

alter table public.settings
  add column if not exists product_columns jsonb not null default '[]'::jsonb;

create or replace function public.product_column_key(p_key text)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(btrim(coalesce(p_key, '')));
$$;

create or replace function public.valid_product_column_key(p_key text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_key ~ '^[a-z][a-z0-9_]{0,30}$'
    and p_key <> all (array[
      'id', 'sku', 'brand', 'name', 'name_ar', 'category', 'unit_price',
      'cost_price', 'reorder_level', 'pieces_per_carton', 'wattage',
      'colour_temperature', 'supplier', 'notes', 'photo_path', 'quantity',
      'is_active', 'archived_at', 'created_at', 'updated_at', 'custom_fields'
    ]);
$$;

create or replace function public.admin_add_product_column(
  p_key text,
  p_label text,
  p_type text default 'text'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := public.product_column_key(p_key);
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_type text := lower(btrim(coalesce(p_type, 'text')));
  v_columns jsonb;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if not public.valid_product_column_key(v_key) then
    raise exception 'Invalid or reserved column key' using errcode = '22023';
  end if;
  if v_label is null or char_length(v_label) > 100 then
    raise exception 'Label is required and must be under 100 characters' using errcode = '22023';
  end if;
  if v_type not in ('text', 'number', 'date') then
    raise exception 'Invalid column type' using errcode = '22023';
  end if;

  select s.product_columns into v_columns from public.settings as s where s.id limit 1;
  if exists (select 1 from jsonb_array_elements(v_columns) as c where c ->> 'key' = v_key) then
    raise exception 'Column already exists' using errcode = '23505';
  end if;

  update public.settings as s
     set product_columns = coalesce(s.product_columns, '[]'::jsonb)
                           || jsonb_build_object(
                                'key', v_key, 'label', v_label, 'type', v_type
                              )
   where s.id
  returning s.product_columns into v_columns;
  return v_columns;
end;
$$;

create or replace function public.admin_rename_product_column(p_key text, p_label text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := public.product_column_key(p_key);
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_columns jsonb;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_label is null or char_length(v_label) > 100 then
    raise exception 'Label is required and must be under 100 characters' using errcode = '22023';
  end if;
  select s.product_columns into v_columns from public.settings as s where s.id limit 1;
  if not exists (select 1 from jsonb_array_elements(v_columns) as c where c ->> 'key' = v_key) then
    raise exception 'Column not found' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(
           case when c ->> 'key' = v_key
                then jsonb_set(c, '{label}', to_jsonb(v_label))
                else c end
         ), '[]'::jsonb)
    into v_columns
    from jsonb_array_elements(v_columns) as c;

  update public.settings as s set product_columns = v_columns where s.id;
  return v_columns;
end;
$$;

create or replace function public.admin_delete_product_column(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := public.product_column_key(p_key);
  v_columns jsonb;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select s.product_columns into v_columns from public.settings as s where s.id limit 1;

  select coalesce(jsonb_agg(c) filter (where c ->> 'key' <> v_key), '[]'::jsonb)
    into v_columns
    from jsonb_array_elements(v_columns) as c;

  update public.products as p
     set custom_fields = p.custom_fields - v_key
   where p.custom_fields ? v_key;

  update public.settings as s set product_columns = v_columns where s.id;
  return v_columns;
end;
$$;

create or replace function public.admin_merge_product_columns(
  p_keys text[],
  p_target text,
  p_label text,
  p_separator text default ' ',
  p_delete_sources boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target text := public.product_column_key(p_target);
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_separator text := coalesce(p_separator, ' ');
  v_keys text[] := array(select distinct public.product_column_key(k) from unnest(p_keys) as k);
  v_columns jsonb;
  v_product record;
  v_key text;
  v_values text[];
  v_value text;
  v_changed integer := 0;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(array_length(v_keys, 1), 0) = 0 then
    raise exception 'At least one source column is required' using errcode = '22023';
  end if;
  if not public.valid_product_column_key(v_target) then
    raise exception 'Invalid or reserved target column key' using errcode = '22023';
  end if;
  if v_label is null or char_length(v_label) > 100 then
    raise exception 'Label is required and must be under 100 characters' using errcode = '22023';
  end if;

  select s.product_columns into v_columns from public.settings as s where s.id limit 1;
  foreach v_key in array v_keys loop
    if not public.valid_product_column_key(v_key)
       or not exists (select 1 from jsonb_array_elements(v_columns) as c where c ->> 'key' = v_key) then
      raise exception 'Source column % does not exist', v_key using errcode = 'P0002';
    end if;
  end loop;

  for v_product in select id, custom_fields from public.products where is_active loop
    v_values := array[]::text[];
    foreach v_key in array v_keys loop
      v_value := nullif(btrim(coalesce(v_product.custom_fields ->> v_key, '')), '');
      if v_value is not null then
        v_values := v_values || v_value;
      end if;
    end loop;

    v_value := array_to_string(v_values, v_separator);
    update public.products as p
       set custom_fields =
         case when p_delete_sources
              then (p.custom_fields - v_keys) || jsonb_build_object(v_target, v_value)
              else p.custom_fields || jsonb_build_object(v_target, v_value)
         end
     where p.id = v_product.id;
    v_changed := v_changed + 1;
  end loop;

  if not exists (select 1 from jsonb_array_elements(v_columns) as c where c ->> 'key' = v_target) then
    v_columns := v_columns || jsonb_build_object(
      'key', v_target, 'label', v_label, 'type', 'text'
    );
  else
    select coalesce(jsonb_agg(
             case when c ->> 'key' = v_target
                  then jsonb_set(c, '{label}', to_jsonb(v_label))
                  else c end
           ), '[]'::jsonb)
      into v_columns
      from jsonb_array_elements(v_columns) as c;
  end if;

  if p_delete_sources then
    select coalesce(jsonb_agg(c) filter (
             where c ->> 'key' = v_target
                or (c ->> 'key') <> all(v_keys)
           ), '[]'::jsonb)
      into v_columns
      from jsonb_array_elements(v_columns) as c;
  end if;

  update public.settings as s set product_columns = v_columns where s.id;
  return jsonb_build_object('columns', v_columns, 'productsUpdated', v_changed);
end;
$$;

create or replace function public.admin_create_product(
  p_brand text,
  p_name text,
  p_sku text default null,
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
  p_opening_quantity integer default 0,
  p_custom_fields jsonb default '{}'::jsonb
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product public.products;
  v_brand text := nullif(btrim(coalesce(p_brand, '')), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_allowed jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_brand is null or v_name is null or char_length(v_brand) > 120 or char_length(v_name) > 200 then
    raise exception 'Brand and name are required' using errcode = '22023';
  end if;
  if p_unit_price is not null and p_unit_price < 0
     or p_cost_price is not null and p_cost_price < 0
     or p_reorder_level is not null and p_reorder_level < 0
     or p_pieces_per_carton is not null and p_pieces_per_carton <= 0
     or p_opening_quantity is null or p_opening_quantity < 0 then
    raise exception 'Invalid numeric value' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_custom_fields), '') <> 'object' then
    raise exception 'Custom fields must be an object' using errcode = '22023';
  end if;

  select s.product_columns into v_allowed from public.settings as s where s.id limit 1;
  if exists (
    select 1 from jsonb_object_keys(p_custom_fields) as k
    where not exists (select 1 from jsonb_array_elements(v_allowed) as c where c ->> 'key' = k)
  ) then
    raise exception 'Unknown custom column' using errcode = '22023';
  end if;

  insert into public.products
    (brand, name, sku, name_ar, category, unit_price, cost_price,
     reorder_level, pieces_per_carton, wattage, colour_temperature,
     supplier, notes, custom_fields)
  values
    (v_brand, v_name,
     nullif(btrim(coalesce(p_sku, '')), ''),
     nullif(btrim(coalesce(p_name_ar, '')), ''),
     nullif(btrim(coalesce(p_category, '')), ''),
     p_unit_price, p_cost_price, p_reorder_level, p_pieces_per_carton,
     nullif(btrim(coalesce(p_wattage, '')), ''),
     nullif(btrim(coalesce(p_colour_temperature, '')), ''),
     nullif(btrim(coalesce(p_supplier, '')), ''),
     nullif(btrim(coalesce(p_notes, '')), ''),
     p_custom_fields)
  returning * into v_product;

  if p_opening_quantity > 0 then
    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (v_product.id, p_opening_quantity, 'opening', 'manual', 'Manual opening balance', auth.uid());
    select * into v_product from public.products where id = v_product.id;
  end if;

  return v_product;
end;
$$;

create or replace function public.admin_batch_create_products(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_product public.products;
  v_errors jsonb := '[]'::jsonb;
  v_inserted integer := 0;
  v_row integer := 0;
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
    begin
      v_product := public.admin_create_product(
        p_brand => v_item ->> 'brand',
        p_name => v_item ->> 'name',
        p_sku => v_item ->> 'sku',
        p_unit_price => case when nullif(v_item ->> 'unit_price', '') is null then null
                             else (v_item ->> 'unit_price')::numeric end,
        p_opening_quantity => case when nullif(v_item ->> 'quantity', '') is null then 0
                                   else (v_item ->> 'quantity')::integer end,
        p_custom_fields => case when jsonb_typeof(v_item -> 'custom_fields') = 'object'
                                then v_item -> 'custom_fields' else '{}'::jsonb end
      );
      v_inserted := v_inserted + 1;
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row, 'message', sqlerrm
      ));
    end;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'errors', v_errors);
end;
$$;

create or replace function public.admin_update_custom_field(
  p_product_id uuid,
  p_key text,
  p_value text
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := public.product_column_key(p_key);
  v_product public.products;
  v_allowed jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select s.product_columns into v_allowed from public.settings as s where s.id limit 1;
  if not exists (select 1 from jsonb_array_elements(v_allowed) as c where c ->> 'key' = v_key) then
    raise exception 'Column not found' using errcode = 'P0002';
  end if;
  select p.* into v_product from public.products as p where p.id = p_product_id for update;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  if v_product.archived_at is not null then
    raise exception 'Archived products cannot be edited' using errcode = '23514';
  end if;

  update public.products as p
     set custom_fields = p.custom_fields || jsonb_build_object(
           v_key, nullif(btrim(coalesce(p_value, '')), '')
         )
   where p.id = p_product_id
  returning p.* into v_product;
  return v_product;
end;
$$;

create or replace function public.admin_archive_products(p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.products
     set is_active = false, archived_at = now()
   where id = any(coalesce(p_ids, '{}'::uuid[]))
     and archived_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.product_column_key(text) from public;
revoke all on function public.valid_product_column_key(text) from public;
grant execute on function public.product_column_key(text) to authenticated;
grant execute on function public.valid_product_column_key(text) to authenticated;

revoke all on function public.admin_add_product_column(text, text, text) from public;
revoke all on function public.admin_rename_product_column(text, text) from public;
revoke all on function public.admin_delete_product_column(text) from public;
revoke all on function public.admin_merge_product_columns(text[], text, text, text, boolean) from public;
revoke all on function public.admin_create_product(text, text, text, text, text, numeric, numeric, integer, integer, text, text, text, text, integer, jsonb) from public;
revoke all on function public.admin_batch_create_products(jsonb) from public;
revoke all on function public.admin_update_custom_field(uuid, text, text) from public;
revoke all on function public.admin_archive_products(uuid[]) from public;

grant execute on function public.admin_add_product_column(text, text, text) to authenticated;
grant execute on function public.admin_rename_product_column(text, text) to authenticated;
grant execute on function public.admin_delete_product_column(text) to authenticated;
grant execute on function public.admin_merge_product_columns(text[], text, text, text, boolean) to authenticated;
grant execute on function public.admin_create_product(text, text, text, text, text, numeric, numeric, integer, integer, text, text, text, text, integer, jsonb) to authenticated;
grant execute on function public.admin_batch_create_products(jsonb) to authenticated;
grant execute on function public.admin_update_custom_field(uuid, text, text) to authenticated;
grant execute on function public.admin_archive_products(uuid[]) to authenticated;

commit;


-- ===== supabase/migrations/0008_document_pdfs.sql =====
-- =============================================================================
-- Stored PDFs and signed share links for invoices and quotations.
-- Requires 0001-0007.
-- =============================================================================

begin;

alter table public.documents
  add column if not exists pdf_files jsonb not null default '{}'::jsonb;

create or replace function public.get_document_pdf_file(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_language text := lower(btrim(coalesce(p_language, 'en')));
  v_result jsonb;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_language not in ('en', 'ar') then
    raise exception 'Unsupported language' using errcode = '22023';
  end if;

  select d.pdf_files -> v_language into v_result
    from public.documents as d
   where d.id = p_id;

  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  return coalesce(v_result, 'null'::jsonb);
end;
$$;

create or replace function public.get_document_pdf_payload(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_language text := lower(btrim(coalesce(p_language, 'en')));
  v_document public.documents;
  v_customer public.customers;
  v_settings public.settings;
  v_paid numeric;
  v_payment_count integer;
begin
  if not public.is_active_user()
     or not (
       public.has_role('admin'::public.user_role)
       or public.has_role('sales'::public.user_role)
     ) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_language not in ('en', 'ar') then
    raise exception 'Unsupported language' using errcode = '22023';
  end if;

  select * into v_document from public.documents as d where d.id = p_id;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type not in ('invoice', 'quotation') then
    raise exception 'Only invoices and quotations have PDFs' using errcode = '23514';
  end if;
  if v_document.status = 'void' then
    raise exception 'Void documents cannot be shared' using errcode = '23514';
  end if;

  select * into v_customer from public.customers as c where c.id = v_document.customer_id;
  select * into v_settings from public.settings as s where s.id limit 1;

  select coalesce(sum(amount), 0), count(*)
    into v_paid, v_payment_count
    from public.payments as pay where pay.document_id = p_id;

  return jsonb_build_object(
    'document', to_jsonb(v_document),
    'customer', to_jsonb(v_customer),
    'lines', (
      select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at, l.id), '[]'::jsonb)
        from public.document_lines as l where l.document_id = p_id
    ),
    'settings', jsonb_build_object(
      'company_name', v_settings.company_name,
      'company_name_ar', v_settings.company_name_ar,
      'address', v_settings.address,
      'vat_number', v_settings.vat_number,
      'commercial_registration', v_settings.commercial_registration,
      'logo_path', v_settings.logo_path,
      'bank_details', v_settings.bank_details,
      'terms', v_settings.terms,
      'currency', v_settings.currency,
      'zatca_enabled', v_settings.zatca_enabled
    ),
    'payments', jsonb_build_object('total', v_paid, 'count', v_payment_count),
    'language', v_language,
    'source', jsonb_build_object(
      'documentUpdatedAt', v_document.updated_at,
      'customerUpdatedAt', v_customer.updated_at,
      'settingsUpdatedAt', v_settings.updated_at,
      'lineCount', (select count(*) from public.document_lines as l where l.document_id = p_id),
      'paymentCount', v_payment_count,
      'paymentTotal', v_paid,
      'logoPath', v_settings.logo_path
    )
  );
end;
$$;

create or replace function public.mark_document_pdf(
  p_id uuid,
  p_language text,
  p_path text,
  p_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_language text := lower(btrim(coalesce(p_language, 'en')));
  v_document public.documents;
  v_files jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_language not in ('en', 'ar') then
    raise exception 'Unsupported language' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_path, '')), '') is null or nullif(btrim(coalesce(p_hash, '')), '') is null then
    raise exception 'Path and hash are required' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type not in ('invoice', 'quotation') then
    raise exception 'Only invoices and quotations have PDFs' using errcode = '23514';
  end if;

  v_files := coalesce(v_document.pdf_files, '{}'::jsonb) || jsonb_build_object(
    v_language, jsonb_build_object(
      'path', btrim(p_path),
      'hash', btrim(p_hash),
      'generatedAt', now()
    )
  );

  update public.documents as d
     set pdf_files = v_files
   where d.id = p_id
  returning pdf_files into v_files;
  return v_files;
end;
$$;

-- Private bucket. Signed URLs are minted only by the Edge Function using the
-- service role; no client RLS policy is granted on this bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'document-pdfs',
  'document-pdfs',
  false,
  10485760,
  array['application/pdf']::text[]
)
on conflict (id) do update
   set public = excluded.public,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

revoke all on function public.get_document_pdf_file(uuid, text) from public;
revoke all on function public.get_document_pdf_payload(uuid, text) from public;
revoke all on function public.mark_document_pdf(uuid, text, text, text) from public;

grant execute on function public.get_document_pdf_file(uuid, text) to authenticated;
grant execute on function public.get_document_pdf_payload(uuid, text) to authenticated;
grant execute on function public.mark_document_pdf(uuid, text, text, text) to authenticated;

commit;


-- ===== supabase/migrations/0009_document_line_timestamps.sql =====
-- Add the timestamp assumed by document read models when ordering lines.
begin;

alter table public.document_lines
  add column if not exists created_at timestamptz not null default now();

commit;


-- ===== supabase/migrations/0010_lychee_document_layout.sql =====
-- LYCHEE-style document layouts: user-entered numbers, salesmen, extra
-- reference fields, barcode/unit snapshots and optional ZATCA on bills.
-- Requires 0001-0009.

begin;

alter table public.products
  add column if not exists barcode text,
  add column if not exists unit text not null default 'PCS';

alter table public.document_lines
  add column if not exists barcode text,
  add column if not exists unit text not null default 'PCS';

alter table public.documents
  add column if not exists number_user_defined boolean not null default false,
  add column if not exists do_no text,
  add column if not exists lpo_no text,
  add column if not exists remarks text,
  add column if not exists zatca_qr boolean not null default false,
  add column if not exists salesman_id uuid;

alter table public.settings
  add column if not exists landline text,
  add column if not exists mobile text,
  add column if not exists email text,
  add column if not exists website text,
  add column if not exists bank_account_name text,
  add column if not exists bank_name text,
  add column if not exists iban text,
  add column if not exists swift text,
  add column if not exists watermark_enabled boolean not null default false,
  add column if not exists require_customer_vat_for_invoice boolean not null default false;

create table if not exists public.salesmen (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.documents
  drop constraint if exists documents_salesman_fkey;
alter table public.documents
  add constraint documents_salesman_fkey foreign key (salesman_id)
  references public.salesmen (id) on delete set null;

revoke all on public.salesmen from anon, authenticated;
grant select on public.salesmen to authenticated;
alter table public.salesmen enable row level security;
drop policy if exists "salesmen_select_active" on public.salesmen;
create policy "salesmen_select_active" on public.salesmen
  for select to authenticated using (public.is_active_user() and active);

create or replace function public.admin_upsert_salesman(
  p_id uuid default null,
  p_name text default null,
  p_phone text default null,
  p_active boolean default null
)
returns public.salesmen
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_result public.salesmen;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_id is null then
    if v_name is null then raise exception 'Name is required' using errcode = '22023'; end if;
    insert into public.salesmen (name, phone, active)
    values (v_name, nullif(btrim(coalesce(p_phone, '')), ''), coalesce(p_active, true))
    returning * into v_result;
  else
    update public.salesmen as s
       set name = coalesce(v_name, s.name),
           phone = coalesce(nullif(btrim(coalesce(p_phone, '')), ''), s.phone),
           active = coalesce(p_active, s.active)
     where s.id = p_id
    returning * into v_result;
    if not found then raise exception 'Salesman not found' using errcode = 'P0002'; end if;
  end if;
  return v_result;
end;
$$;

create or replace function public.create_invoice_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_issue boolean default true,
  p_due_date date default null,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_old_number text;
  v_new_number text;
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be an object' using errcode = '22023';
  end if;

  if (select require_customer_vat_for_invoice from public.settings where id)
     and not public.has_role('admin'::public.user_role)
     and coalesce(btrim((select c.vat_number from public.customers as c where c.id = p_customer_id)), '') = '' then
    raise exception 'Customer VAT number is required' using errcode = '23514';
  end if;

  v_result := public.create_invoice(
    p_customer_id, p_lines, p_discount, p_notes, p_terms, p_issue, p_due_date
  );
  v_id := (v_result ->> 'id')::uuid;
  v_old_number := v_result ->> 'number';
  v_new_number := coalesce(nullif(btrim(p_meta ->> 'number'), ''), v_old_number);

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number = v_new_number,
         number_user_defined = v_new_number <> v_old_number,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false)
   where d.id = v_id;

  if v_new_number <> v_old_number then
    update public.stock_movements as m
       set reference = v_new_number,
           note = 'Invoice ' || v_new_number
     where m.document_id = v_id;
  end if;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_new_number);
end;
$$;

create or replace function public.create_quotation_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_old_number text;
  v_new_number text;
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be an object' using errcode = '22023';
  end if;

  v_result := public.create_quotation(
    p_customer_id, p_lines, p_discount, p_notes, p_terms,
    p_valid_until, p_parent_id, p_version
  );
  v_id := (v_result ->> 'id')::uuid;
  v_old_number := v_result ->> 'number';
  v_new_number := coalesce(nullif(btrim(p_meta ->> 'number'), ''), v_old_number);

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number = v_new_number,
         number_user_defined = v_new_number <> v_old_number,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false)
   where d.id = v_id;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_new_number);
end;
$$;

create or replace function public.get_document_pdf_payload_v2(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_document public.documents;
  v_settings public.settings;
  v_salesman public.salesmen;
begin
  v_payload := public.get_document_pdf_payload(p_id, p_language);
  select * into v_document from public.documents as d where d.id = p_id;
  select * into v_settings from public.settings as s where s.id limit 1;
  if v_document.salesman_id is not null then
    select * into v_salesman from public.salesmen as s where s.id = v_document.salesman_id;
  end if;

  return v_payload || jsonb_build_object(
    'document', (v_payload -> 'document') || jsonb_build_object(
      'do_no', v_document.do_no,
      'lpo_no', v_document.lpo_no,
      'remarks', v_document.remarks,
      'zatca_qr', v_document.zatca_qr,
      'number_user_defined', v_document.number_user_defined
    ),
    'settings', (v_payload -> 'settings') || jsonb_build_object(
      'landline', v_settings.landline,
      'mobile', v_settings.mobile,
      'email', v_settings.email,
      'website', v_settings.website,
      'bank_account_name', v_settings.bank_account_name,
      'bank_name', v_settings.bank_name,
      'iban', v_settings.iban,
      'swift', v_settings.swift,
      'watermark_enabled', v_settings.watermark_enabled
    ),
    'salesman', case when v_salesman.id is null then 'null'::jsonb else to_jsonb(v_salesman) end
  );
end;
$$;

create or replace function public.admin_update_settings(
  p_low_stock_threshold integer default null,
  p_vat_rate numeric default null,
  p_currency text default null,
  p_company_name text default null,
  p_company_name_ar text default null,
  p_address text default null,
  p_vat_number text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms text default null,
  p_allow_negative_stock boolean default null,
  p_zatca_enabled boolean default null,
  p_logo_path text default null,
  p_bank_details text default null,
  p_landline text default null,
  p_mobile text default null,
  p_email text default null,
  p_website text default null,
  p_bank_account_name text default null,
  p_bank_name text default null,
  p_iban text default null,
  p_swift text default null,
  p_watermark_enabled boolean default null,
  p_require_customer_vat_for_invoice boolean default null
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
     set low_stock_threshold = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate = coalesce(p_vat_rate, s.vat_rate),
         currency = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name = coalesce(p_company_name, s.company_name),
         company_name_ar = coalesce(p_company_name_ar, s.company_name_ar),
         address = coalesce(p_address, s.address),
         vat_number = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms = coalesce(p_terms, s.terms),
         allow_negative_stock = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled = coalesce(p_zatca_enabled, s.zatca_enabled),
         logo_path = case when p_logo_path = '' then null else coalesce(p_logo_path, s.logo_path) end,
         bank_details = coalesce(p_bank_details, s.bank_details),
         landline = coalesce(p_landline, s.landline),
         mobile = coalesce(p_mobile, s.mobile),
         email = coalesce(p_email, s.email),
         website = coalesce(p_website, s.website),
         bank_account_name = coalesce(p_bank_account_name, s.bank_account_name),
         bank_name = coalesce(p_bank_name, s.bank_name),
         iban = coalesce(p_iban, s.iban),
         swift = coalesce(p_swift, s.swift),
         watermark_enabled = coalesce(p_watermark_enabled, s.watermark_enabled),
         require_customer_vat_for_invoice = coalesce(
           p_require_customer_vat_for_invoice, s.require_customer_vat_for_invoice
         )
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_upsert_salesman(uuid, text, text, boolean) from public;
grant execute on function public.admin_upsert_salesman(uuid, text, text, boolean) to authenticated;
revoke all on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) from public;
grant execute on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) to authenticated;
revoke all on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) from public;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
revoke all on function public.get_document_pdf_payload_v2(uuid, text) from public;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to authenticated;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text, text, text, text, text, text, text, text, text, boolean, boolean) to authenticated;

commit;


-- ===== supabase/migrations/0011_product_codes.sql =====
-- Barcode/unit support for products and document line snapshots.
begin;

create or replace function public.admin_create_product_with_codes(
  p_brand text,
  p_name text,
  p_sku text default null,
  p_barcode text default null,
  p_unit text default 'PCS',
  p_unit_price numeric default null,
  p_opening_quantity integer default 0
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.products;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(btrim(p_unit), '') = '' then
    raise exception 'Unit is required' using errcode = '22023';
  end if;

  select public.admin_create_product(
    p_brand => p_brand,
    p_name => p_name,
    p_sku => p_sku,
    p_unit_price => p_unit_price,
    p_opening_quantity => p_opening_quantity
  ) into v_result;

  update public.products as p
     set barcode = nullif(btrim(coalesce(p_barcode, '')), ''),
         unit = btrim(p_unit)
   where p.id = v_result.id
  returning p.* into v_result;
  return v_result;
end;
$$;

create or replace function public.admin_update_product_codes(
  p_id uuid,
  p_barcode text,
  p_unit text
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.products;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(btrim(p_unit), '') = '' then
    raise exception 'Unit is required' using errcode = '22023';
  end if;
  select p.* into v_result from public.products as p where p.id = p_id for update;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  if v_result.archived_at is not null then
    raise exception 'Archived products cannot be edited' using errcode = '23514';
  end if;

  update public.products as p
     set barcode = nullif(btrim(coalesce(p_barcode, '')), ''),
         unit = btrim(p_unit)
   where p.id = p_id
  returning p.* into v_result;
  return v_result;
end;
$$;

grant execute on function public.admin_create_product_with_codes(text, text, text, text, text, numeric, integer) to authenticated;
grant execute on function public.admin_update_product_codes(uuid, text, text) to authenticated;

commit;


-- =============================================================================

-- =============================================================================

-- =============================================================================
-- Product photo gallery: multiple images per product, thumbnails, ordering,
-- public storage bucket, and optional photos on quotation PDFs.
-- Requires 0001-0011.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Storage bucket. Public with unguessable random paths. Limit raised to 10 MB.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-photos',
  'product-photos',
  true,
  10485760,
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
    and split_part(name, '/', 1) = 'products'
    and (public.has_role('admin'::public.user_role)
         or public.has_role('warehouse'::public.user_role))
  )
  with check (
    bucket_id = 'product-photos'
    and split_part(name, '/', 1) = 'products'
    and (public.has_role('admin'::public.user_role)
         or public.has_role('warehouse'::public.user_role))
  );

-- -----------------------------------------------------------------------------
-- 2. Table: one row per photo, exactly one primary per product.
-- -----------------------------------------------------------------------------
create table if not exists public.product_images (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references public.products (id) on delete cascade,
  main_path   text not null,
  thumb_path  text not null,
  width       integer,
  height      integer,
  file_size   bigint,
  is_primary  boolean not null default false,
  sort_order  integer not null default 0,
  uploaded_by uuid references auth.users (id) on delete set null,
  uploaded_at timestamptz not null default now(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists product_images_product_idx
  on public.product_images (product_id, sort_order, created_at);

create unique index if not exists product_images_one_primary
  on public.product_images (product_id) where is_primary;

drop trigger if exists product_images_set_updated_at on public.product_images;
create trigger product_images_set_updated_at
  before update on public.product_images
  for each row execute function public.set_updated_at();

-- Migrate the legacy single photo_path into the new gallery.
insert into public.product_images
  (product_id, main_path, thumb_path, is_primary, sort_order, uploaded_at)
select p.id, p.photo_path, p.photo_path, true, 0, p.updated_at
  from public.products as p
 where p.photo_path is not null
   and btrim(p.photo_path) <> ''
   and not exists (
     select 1 from public.product_images as pi where pi.product_id = p.id
   );

create or replace function public.product_images_single_primary()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.is_primary then
    update public.product_images as pi
       set is_primary = false
     where pi.product_id = new.product_id
       and pi.id <> new.id
       and pi.is_primary;
  end if;
  return new;
end;
$$;

drop trigger if exists product_images_single_primary on public.product_images;
create trigger product_images_single_primary
  before insert or update of is_primary on public.product_images
  for each row execute function public.product_images_single_primary();

create or replace function public.product_images_promote_primary()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.is_primary then
    update public.product_images as pi
       set is_primary = true
     where pi.id = (
       select candidate.id
         from public.product_images as candidate
        where candidate.product_id = old.product_id
        order by candidate.sort_order, candidate.created_at, candidate.id
        limit 1
     );
  end if;
  return null;
end;
$$;

drop trigger if exists product_images_promote_primary on public.product_images;
create trigger product_images_promote_primary
  after delete on public.product_images
  for each row execute function public.product_images_promote_primary();

-- Keep the legacy products.photo_path column in sync for older read paths.
create or replace function public.product_images_sync_product()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_product_id uuid;
  v_path text;
begin
  if tg_op = 'DELETE' then
    v_product_id := old.product_id;
  else
    v_product_id := new.product_id;
  end if;

  select pi.main_path into v_path
    from public.product_images as pi
   where pi.product_id = v_product_id and pi.is_primary
   limit 1;

  update public.products as p
     set photo_path = v_path
   where p.id = v_product_id;
  return null;
end;
$$;

drop trigger if exists product_images_sync_product on public.product_images;
create trigger product_images_sync_product
  after insert or update or delete on public.product_images
  for each row execute function public.product_images_sync_product();

-- -----------------------------------------------------------------------------
-- 3. RLS. Everyone active can read. Only admin and warehouse can change photos.
-- -----------------------------------------------------------------------------
alter table public.product_images enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'product_images'
  ) then
    alter publication supabase_realtime add table public.product_images;
  end if;
end
$$;

drop policy if exists "product_images_read" on public.product_images;
create policy "product_images_read"
  on public.product_images for select to authenticated
  using (public.is_active_user());

drop policy if exists "product_images_write" on public.product_images;
create policy "product_images_write"
  on public.product_images for all to authenticated
  using (
    public.has_role('admin'::public.user_role)
    or public.has_role('warehouse'::public.user_role)
  )
  with check (
    public.has_role('admin'::public.user_role)
    or public.has_role('warehouse'::public.user_role)
  );

-- -----------------------------------------------------------------------------
-- 4. Write RPCs. Storage file removal is handled by the client after success.
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_primary_photo(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.product_images as pi set is_primary = true where pi.id = p_id;
  if not found then raise exception 'Photo not found' using errcode = 'P0002'; end if;
end;
$$;

create or replace function public.admin_reorder_photos(
  p_product_id uuid,
  p_order uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select count(*) into v_count
    from public.product_images as pi
   where pi.product_id = p_product_id and pi.id = any(p_order);
  if v_count <> coalesce(array_length(p_order, 1), 0) then
    raise exception 'Photo order does not match this product' using errcode = '22023';
  end if;

  update public.product_images as pi
     set sort_order = item.ordinality - 1
    from unnest(p_order) with ordinality as item(id, ordinality)
   where pi.id = item.id;
end;
$$;

create or replace function public.admin_delete_photo(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_paths jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select jsonb_build_object('main', pi.main_path, 'thumb', pi.thumb_path)
    into v_paths
    from public.product_images as pi
   where pi.id = p_id;
  if v_paths is null then raise exception 'Photo not found' using errcode = 'P0002'; end if;

  delete from public.product_images as pi where pi.id = p_id;
  return v_paths;
end;
$$;

revoke all on function public.admin_set_primary_photo(uuid) from public;
grant execute on function public.admin_set_primary_photo(uuid) to authenticated;
revoke all on function public.admin_reorder_photos(uuid, uuid[]) from public;
grant execute on function public.admin_reorder_photos(uuid, uuid[]) to authenticated;
revoke all on function public.admin_delete_photo(uuid) from public;
grant execute on function public.admin_delete_photo(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. Quotation photo switch and PDF payload extension.
-- -----------------------------------------------------------------------------
alter table public.documents
  add column if not exists show_photos boolean not null default false;

create or replace function public.get_document_pdf_payload_v2(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_document public.documents;
  v_settings public.settings;
  v_salesman public.salesmen;
  v_lines jsonb;
  v_photos jsonb;
begin
  v_payload := public.get_document_pdf_payload(p_id, p_language);
  select * into v_document from public.documents as d where d.id = p_id;
  select * into v_settings from public.settings as s where s.id limit 1;
  if v_document.salesman_id is not null then
    select * into v_salesman from public.salesmen as s where s.id = v_document.salesman_id;
  end if;

  select coalesce(jsonb_agg(
           to_jsonb(l) || jsonb_build_object(
             'image_path', (
               select pi.main_path
                 from public.product_images as pi
                where pi.product_id = l.product_id and pi.is_primary
                limit 1
             )
           )
           order by l.created_at, l.id
         ), '[]'::jsonb)
    into v_lines
    from public.document_lines as l
   where l.document_id = p_id;

  select coalesce(jsonb_agg(pi.main_path order by pi.sort_order, pi.created_at), '[]'::jsonb)
    into v_photos
    from public.product_images as pi
    join public.document_lines as l on l.product_id = pi.product_id
   where l.document_id = p_id;

  return v_payload || jsonb_build_object(
    'document', (v_payload -> 'document') || jsonb_build_object(
      'do_no', v_document.do_no,
      'lpo_no', v_document.lpo_no,
      'remarks', v_document.remarks,
      'zatca_qr', v_document.zatca_qr,
      'number_user_defined', v_document.number_user_defined,
      'show_photos', case when v_document.type = 'quotation' then v_document.show_photos else false end
    ),
    'lines', v_lines,
    'settings', (v_payload -> 'settings') || jsonb_build_object(
      'landline', v_settings.landline,
      'mobile', v_settings.mobile,
      'email', v_settings.email,
      'website', v_settings.website,
      'bank_account_name', v_settings.bank_account_name,
      'bank_name', v_settings.bank_name,
      'iban', v_settings.iban,
      'swift', v_settings.swift,
      'watermark_enabled', v_settings.watermark_enabled
    ),
    'salesman', case when v_salesman.id is null then 'null'::jsonb else to_jsonb(v_salesman) end,
    'source', (v_payload -> 'source') || jsonb_build_object(
      'showPhotos', case when v_document.type = 'quotation' then v_document.show_photos else false end,
      'photoPaths', v_photos
    )
  );
end;
$$;

revoke all on function public.get_document_pdf_payload_v2(uuid, text) from public;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to authenticated;

commit;

-- =============================================================================
-- Dashboard photo fields: primary thumbnail path, has_photos flag, no-photo
-- filter and a catalogue-wide missing-photo count.
-- Requires 0012.
-- =============================================================================

begin;

drop function if exists public.get_inventory_dashboard(text, text, text, text, text, integer, integer);

create or replace function public.get_inventory_dashboard(
  p_search   text default '',
  p_brand    text default null,
  p_status   text default null,
  p_sort     text default 'name',
  p_dir      text default 'asc',
  p_limit    integer default 50,
  p_offset   integer default 0,
  p_no_photo boolean default false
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
  v_nophoto_count   bigint;
  v_filtered_count  bigint;
  v_filtered_pieces bigint;
  v_filtered_value  numeric;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select s.low_stock_threshold into v_threshold from public.settings as s where s.id limit 1;
  v_threshold := coalesce(v_threshold, 0);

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

  select count(*),
         coalesce(sum(p.quantity), 0),
         coalesce(sum(p.quantity * coalesce(p.unit_price, 0)), 0),
         count(*) filter (where p.quantity <= 0),
         count(*) filter (where p.quantity > 0 and p.quantity <= coalesce(p.reorder_level, v_threshold)),
         count(*) filter (where p.unit_price is null),
         count(*) filter (where not exists (
           select 1 from public.product_images as pi where pi.product_id = p.id
         ))
    into v_total_products, v_total_pieces, v_total_value,
         v_out_count, v_low_count, v_noprice_count, v_nophoto_count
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
            or coalesce(p.sku, '') ilike '%' || v_search || '%'
            or coalesce(p.barcode, '') ilike '%' || v_search || '%')
       and (v_brand is null or btrim(p.brand) = v_brand)
       and (v_status is null or (
             case
               when p.quantity <= 0 then 'out'
               when p.quantity <= coalesce(p.reorder_level, v_threshold) then 'low'
               else 'ok'
             end
           ) = v_status)
       and (not p_no_photo or not exists (
         select 1 from public.product_images as pi where pi.product_id = p.id
       ))
  )
  select count(*), coalesce(sum(quantity), 0),
         coalesce(sum(quantity * coalesce(unit_price, 0)), 0)
    into v_filtered_count, v_filtered_pieces, v_filtered_value
    from filtered;

  execute format($query$
    with filtered as (
      select p.id, p.sku, p.brand, p.name, p.name_ar, p.category, p.quantity,
             p.unit_price, p.reorder_level, p.photo_path,
             exists (
               select 1 from public.product_images as pi where pi.product_id = p.id
             ) as has_photos,
             case
               when p.quantity <= 0 then 'out'
               when p.quantity <= coalesce(p.reorder_level, $3) then 'low'
               else 'ok'
             end as status
        from public.products as p
       where p.is_active
         and ($1 = '' or p.name ilike '%%' || $1 || '%%'
              or coalesce(p.sku, '') ilike '%%' || $1 || '%%'
              or coalesce(p.barcode, '') ilike '%%' || $1 || '%%')
         and ($2 is null or btrim(p.brand) = $2)
         and ($4 is null or (
               case
                 when p.quantity <= 0 then 'out'
                 when p.quantity <= coalesce(p.reorder_level, $3) then 'low'
                 else 'ok'
               end
             ) = $4)
         and ($7 = false or not exists (
               select 1 from public.product_images as pi where pi.product_id = p.id
         ))
    )
    select coalesce(jsonb_agg(to_jsonb(f) order by %I %s, name asc), '[]'::jsonb)
      from (select * from filtered limit $5 offset $6) as f
  $query$, v_order, v_direction)
    into v_items
    using v_search, v_brand, v_threshold, v_status, p_limit, p_offset, p_no_photo;

  return jsonb_build_object(
    'threshold', v_threshold,
    'items', v_items,
    'totals', jsonb_build_object(
      'products', v_total_products,
      'pieces', v_total_pieces,
      'value', v_total_value,
      'out', v_out_count,
      'low', v_low_count,
      'noPrice', v_noprice_count,
      'noPhoto', v_nophoto_count
    ),
    'filtered', jsonb_build_object(
      'count', v_filtered_count,
      'pieces', v_filtered_pieces,
      'value', v_filtered_value
    )
  );
end;
$$;

revoke all on function public.get_inventory_dashboard(text, text, text, text, text, integer, integer, boolean) from public;
grant execute on function public.get_inventory_dashboard(text, text, text, text, text, integer, integer, boolean) to authenticated;

commit;

-- =============================================================================
-- Per-quotation switch for product photos in generated PDFs.
-- Requires 0012 and 0013.
-- =============================================================================

begin;

create or replace function public.create_quotation_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_old_number text;
  v_new_number text;
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be object' using errcode = '22023';
  end if;

  v_result := public.create_quotation(
    p_customer_id, p_lines, p_discount, p_notes, p_terms,
    p_valid_until, p_parent_id, p_version
  );
  v_id := (v_result ->> 'id')::uuid;
  v_old_number := v_result ->> 'number';
  v_new_number := coalesce(nullif(btrim(p_meta ->> 'number'), ''), v_old_number);

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number = v_new_number,
         number_user_defined = v_new_number <> v_old_number,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false),
         show_photos = coalesce((p_meta ->> 'show_photos')::boolean, false)
   where d.id = v_id;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_new_number);
end;
$$;

create or replace function public.set_document_photos(p_id uuid, p_show boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_type public.document_type;
  v_status public.document_status;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select d.type, d.status into v_type, v_status
    from public.documents as d where d.id = p_id;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_type <> 'quotation' then
    raise exception 'Photos are only available on quotations' using errcode = '23514';
  end if;
  if v_status = 'void' then
    raise exception 'Void quotations cannot be changed' using errcode = '23514';
  end if;

  update public.documents as d set show_photos = coalesce(p_show, false) where d.id = p_id;
end;
$$;

revoke all on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) from public;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
revoke all on function public.set_document_photos(uuid, boolean) from public;
grant execute on function public.set_document_photos(uuid, boolean) to authenticated;

commit;
-- =============================================================================
-- Service role needs base table privileges for trusted one-time tooling.
-- RLS is bypassed by service_role, but grants are still checked by Postgres.
-- =============================================================================

begin;

grant select, insert, update, delete on public.products to service_role;
grant select, insert, update, delete on public.product_images to service_role;
grant select on public.settings to service_role;

commit;


-- =============================================================================
-- Authenticated users need table privileges to read product photos. RLS policies
-- already allow active users to read and admin/warehouse to write.
-- =============================================================================

begin;

grant select, insert, update, delete on public.product_images to authenticated;

commit;


-- =============================================================================
-- Document correctness: user-typed numbers inside the creation transaction,
-- required validation, convert-to-invoice number and LPO, and settings needed
-- by the printed-layout and WhatsApp work.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. New settings, document and line flags.
-- -----------------------------------------------------------------------------
alter table public.settings
  add column if not exists brand_tagline text,
  add column if not exists watermark_text text,
  add column if not exists watermark_path text,
  add column if not exists whatsapp_payment_line text,
  add column if not exists whatsapp_delivery_line text,
  add column if not exists quantity_decimals integer not null default 0
    check (quantity_decimals between 0 and 3),
  add column if not exists page_border boolean not null default false,
  add column if not exists table_min_height boolean not null default false,
  add column if not exists arabic_header_digits boolean not null default false,
  add column if not exists receiver_signature boolean not null default false,
  add column if not exists qr_size_mm numeric(6, 2) not null default 28.00
    check (qr_size_mm between 20 and 40),
  add column if not exists zatca_mode text not null default 'off'
    check (zatca_mode in ('off', 'optional', 'mandatory')),
  add column if not exists zatca_invoice_type text not null default 'standard'
    check (zatca_invoice_type in ('standard', 'simplified')),
  add column if not exists seller_building_number text,
  add column if not exists seller_street text,
  add column if not exists seller_district text,
  add column if not exists seller_city text,
  add column if not exists seller_postal_code text;

alter table public.documents
  add column if not exists bank_box boolean not null default false,
  add column if not exists receiver_signature boolean not null default false,
  add column if not exists buyer_building_number text,
  add column if not exists buyer_street text,
  add column if not exists buyer_district text,
  add column if not exists buyer_city text,
  add column if not exists buyer_postal_code text,
  add column if not exists zatca_invoice_type text
    check (zatca_invoice_type in ('standard', 'simplified'));

alter table public.document_lines
  add column if not exists vat_category text not null default 'standard'
    check (vat_category in ('standard', 'zero_rated', 'exempt')),
  add column if not exists vat_reason text;

-- -----------------------------------------------------------------------------
-- 2. create_invoice with an optional typed number. The old signature is dropped
--    so eight-argument callers still resolve through the default parameter.
-- -----------------------------------------------------------------------------
drop function if exists public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date);

create or replace function public.create_invoice(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_issue boolean default true,
  p_due_date date default null,
  p_number text default null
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

  v_number := nullif(btrim(coalesce(p_number, '')), '');
  if exists (
    select 1 from public.documents as d
     where d.type = 'invoice' and d.number = v_number
  ) then
    raise exception 'Invoice number already used' using errcode = '23505';
  end if;

  select c.* into v_customer from public.customers as c where c.id = p_customer_id;
  if not found then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  if p_discount is null or p_discount < 0 then
    raise exception 'Discount cannot be negative' using errcode = '22023';
  end if;

  select s.vat_rate, s.currency, s.allow_negative_stock
    into v_default_vat, v_currency, v_allow_negative
    from public.settings as s where s.id limit 1;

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
    if coalesce(v_line ->> 'vat_category', 'standard') not in ('standard', 'zero_rated', 'exempt') then
      raise exception 'Invalid VAT category' using errcode = '22023';
    end if;
    if v_line ->> 'vat_category' in ('zero_rated', 'exempt')
       and nullif(btrim(coalesce(v_line ->> 'vat_reason', '')), '') is null then
      raise exception 'VAT reason is required for zero-rated and exempt lines' using errcode = '22023';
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

  for v_product_id in
    select distinct nullif(btrim(coalesce(line ->> 'product_id', '')), '')::uuid
      from jsonb_array_elements(p_lines) as lines(line)
     order by 1
  loop
    select p.quantity into v_available
      from public.products as p where p.id = v_product_id for update;
    if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  end loop;

  if v_number is null then
    select seq.next_number into v_next
      from public.number_sequences as seq where seq.doc_type = 'invoice' for update;
    update public.number_sequences as seq
       set next_number = v_next + 1
     where seq.doc_type = 'invoice';
    v_number := public.format_document_number('invoice'::public.document_type, v_next);
  end if;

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
      (document_id, product_id, description, quantity, unit_price, discount,
       vat_rate, line_total, vat_category, vat_reason)
    values
      (v_document_id, v_product_id,
       coalesce(nullif(btrim(coalesce(v_line ->> 'description', '')), ''),
                (select name from public.products where id = v_product_id)),
       v_quantity, v_price, v_line_discount, v_vat_rate, v_line_total,
       coalesce(v_line ->> 'vat_category', 'standard'),
       nullif(btrim(coalesce(v_line ->> 'vat_reason', '')), ''));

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

revoke all on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date, text) from public;
grant execute on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. create_quotation with an optional typed number.
-- -----------------------------------------------------------------------------
drop function if exists public.create_quotation(uuid, jsonb, numeric, text, text, date, uuid, integer);

create or replace function public.create_quotation(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1,
  p_number text default null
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

  v_number := nullif(btrim(coalesce(p_number, '')), '');
  if exists (
    select 1 from public.documents as d
     where d.type = 'quotation' and d.number = v_number
  ) then
    raise exception 'Quotation number already used' using errcode = '23505';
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
    if coalesce(v_line ->> 'vat_category', 'standard') not in ('standard', 'zero_rated', 'exempt') then
      raise exception 'Invalid VAT category' using errcode = '22023';
    end if;
    if v_line ->> 'vat_category' in ('zero_rated', 'exempt')
       and nullif(btrim(coalesce(v_line ->> 'vat_reason', '')), '') is null then
      raise exception 'VAT reason is required for zero-rated and exempt lines' using errcode = '22023';
    end if;
    if not exists (select 1 from public.products as p where p.id = v_product_id and p.is_active) then
      raise exception 'Product not found' using errcode = 'P0002';
    end if;
    v_total_net := v_total_net + (v_quantity * v_price - v_discount);
  end loop;

  if p_discount > v_total_net then
    raise exception 'Discount exceeds the quotation value' using errcode = '22023';
  end if;

  if v_number is null then
    select seq.next_number into v_next
      from public.number_sequences as seq where seq.doc_type = 'quotation' for update;
    update public.number_sequences as seq
       set next_number = v_next + 1 where seq.doc_type = 'quotation';
    v_number := public.format_document_number('quotation'::public.document_type, v_next);
  end if;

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
      (document_id, product_id, description, quantity, unit_price, discount,
       vat_rate, line_total, vat_category, vat_reason)
    values
      (v_document_id, v_product_id, v_description, v_quantity, v_price,
       v_discount, v_vat_rate, v_line_net + v_line_vat,
       coalesce(v_line ->> 'vat_category', 'standard'),
       nullif(btrim(coalesce(v_line ->> 'vat_reason', '')), ''));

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

revoke all on function public.create_quotation(uuid, jsonb, numeric, text, text, date, uuid, integer, text) from public;
grant execute on function public.create_quotation(uuid, jsonb, numeric, text, text, date, uuid, integer, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. Details functions require the typed number and pass it into creation.
-- -----------------------------------------------------------------------------
create or replace function public.create_invoice_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_issue boolean default true,
  p_due_date date default null,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_number text := nullif(btrim(coalesce(p_meta ->> 'number', '')), '');
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be object' using errcode = '22023';
  end if;
  if v_number is null then
    raise exception 'Invoice number is required' using errcode = '22023';
  end if;
  if (select require_customer_vat_for_invoice from public.settings where id)
     and not public.has_role('admin'::public.user_role)
     and coalesce(btrim((select c.vat_number from public.customers as c where c.id = p_customer_id)), '') = '' then
    raise exception 'Customer VAT number is required' using errcode = '23514';
  end if;

  v_result := public.create_invoice(
    p_customer_id, p_lines, p_discount, p_notes, p_terms, p_issue, p_due_date, v_number
  );
  v_id := (v_result ->> 'id')::uuid;

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number_user_defined = true,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false),
         bank_box = coalesce((p_meta ->> 'bank_box')::boolean, false),
         receiver_signature = coalesce((p_meta ->> 'receiver_signature')::boolean, false),
         zatca_invoice_type = nullif(btrim(p_meta ->> 'zatca_invoice_type'), '')
   where d.id = v_id;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

create or replace function public.create_quotation_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_number text := nullif(btrim(coalesce(p_meta ->> 'number', '')), '');
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be object' using errcode = '22023';
  end if;
  if v_number is null then
    raise exception 'Quotation number is required' using errcode = '22023';
  end if;

  v_result := public.create_quotation(
    p_customer_id, p_lines, p_discount, p_notes, p_terms,
    p_valid_until, p_parent_id, p_version, v_number
  );
  v_id := (v_result ->> 'id')::uuid;

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number_user_defined = true,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false),
         bank_box = coalesce((p_meta ->> 'bank_box')::boolean, false),
         receiver_signature = coalesce((p_meta ->> 'receiver_signature')::boolean, false),
         show_photos = coalesce((p_meta ->> 'show_photos')::boolean, false)
   where d.id = v_id;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Convert to invoice requires a number and stores the LPO in the same step.
-- -----------------------------------------------------------------------------
drop function if exists public.convert_quotation_to_invoice(uuid);

create or replace function public.convert_quotation_to_invoice(
  p_id uuid,
  p_number text,
  p_lpo_no text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quotation public.documents;
  v_lines jsonb;
  v_result jsonb;
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_number is null then
    raise exception 'Invoice number is required' using errcode = '22023';
  end if;

  select d.* into v_quotation from public.documents as d where d.id = p_id for update;
  if not found or v_quotation.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_quotation.status not in ('draft', 'sent', 'accepted') then
    raise exception 'This quotation cannot be converted' using errcode = '23514';
  end if;
  if exists (select 1 from public.documents as d where d.parent_document_id = p_id and d.type = 'invoice') then
    raise exception 'This quotation already has an invoice' using errcode = '23514';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
            'product_id', l.product_id,
            'description', l.description,
            'quantity', l.quantity,
            'unit_price', l.unit_price,
            'discount', l.discount,
            'vat_rate', l.vat_rate,
            'vat_category', l.vat_category,
            'vat_reason', l.vat_reason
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
    p_issue => false,
    p_number => v_number
  );

  update public.documents as d
     set parent_document_id = p_id,
         lpo_no = nullif(btrim(coalesce(p_lpo_no, '')), ''),
         number_user_defined = true
   where d.id = (v_result ->> 'id')::uuid;

  update public.documents as d set status = 'accepted' where d.id = p_id;

  return v_result;
end;
$$;

revoke all on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) from public;
grant execute on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) to authenticated;
revoke all on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) from public;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
revoke all on function public.convert_quotation_to_invoice(uuid, text, text) from public;
grant execute on function public.convert_quotation_to_invoice(uuid, text, text) to authenticated;

commit;


-- =============================================================================
-- Settings writer and PDF payload extensions for document correctness, print
-- fidelity and WhatsApp output.
-- =============================================================================

begin;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean
);

create or replace function public.admin_update_settings(
  p_low_stock_threshold integer default null,
  p_vat_rate numeric default null,
  p_currency text default null,
  p_company_name text default null,
  p_company_name_ar text default null,
  p_address text default null,
  p_vat_number text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms text default null,
  p_allow_negative_stock boolean default null,
  p_zatca_enabled boolean default null,
  p_logo_path text default null,
  p_bank_details text default null,
  p_landline text default null,
  p_mobile text default null,
  p_email text default null,
  p_website text default null,
  p_bank_account_name text default null,
  p_bank_name text default null,
  p_iban text default null,
  p_swift text default null,
  p_watermark_enabled boolean default null,
  p_require_customer_vat_for_invoice boolean default null,
  p_brand_tagline text default null,
  p_watermark_text text default null,
  p_watermark_path text default null,
  p_whatsapp_payment_line text default null,
  p_whatsapp_delivery_line text default null,
  p_quantity_decimals integer default null,
  p_page_border boolean default null,
  p_table_min_height boolean default null,
  p_arabic_header_digits boolean default null,
  p_receiver_signature boolean default null,
  p_qr_size_mm numeric default null,
  p_zatca_mode text default null,
  p_zatca_invoice_type text default null,
  p_seller_building_number text default null,
  p_seller_street text default null,
  p_seller_district text default null,
  p_seller_city text default null,
  p_seller_postal_code text default null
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
  if p_quantity_decimals is not null and p_quantity_decimals not between 0 and 3 then
    raise exception 'Quantity decimals must be between 0 and 3' using errcode = '22023';
  end if;
  if p_qr_size_mm is not null and p_qr_size_mm not between 20 and 40 then
    raise exception 'QR size must be between 20 and 40 mm' using errcode = '22023';
  end if;
  if p_zatca_mode is not null and p_zatca_mode not in ('off', 'optional', 'mandatory') then
    raise exception 'Invalid ZATCA mode' using errcode = '22023';
  end if;
  if p_zatca_invoice_type is not null and p_zatca_invoice_type not in ('standard', 'simplified') then
    raise exception 'Invalid ZATCA invoice type' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate = coalesce(p_vat_rate, s.vat_rate),
         currency = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name = coalesce(p_company_name, s.company_name),
         company_name_ar = coalesce(p_company_name_ar, s.company_name_ar),
         address = coalesce(p_address, s.address),
         vat_number = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms = coalesce(p_terms, s.terms),
         allow_negative_stock = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled = coalesce(p_zatca_enabled, s.zatca_enabled),
         logo_path = case when p_logo_path = '' then null else coalesce(p_logo_path, s.logo_path) end,
         bank_details = coalesce(p_bank_details, s.bank_details),
         landline = coalesce(p_landline, s.landline),
         mobile = coalesce(p_mobile, s.mobile),
         email = coalesce(p_email, s.email),
         website = coalesce(p_website, s.website),
         bank_account_name = coalesce(p_bank_account_name, s.bank_account_name),
         bank_name = coalesce(p_bank_name, s.bank_name),
         iban = coalesce(p_iban, s.iban),
         swift = coalesce(p_swift, s.swift),
         watermark_enabled = coalesce(p_watermark_enabled, s.watermark_enabled),
         require_customer_vat_for_invoice = coalesce(
           p_require_customer_vat_for_invoice, s.require_customer_vat_for_invoice
         ),
         brand_tagline = coalesce(p_brand_tagline, s.brand_tagline),
         watermark_text = coalesce(p_watermark_text, s.watermark_text),
         watermark_path = case when p_watermark_path = '' then null else coalesce(p_watermark_path, s.watermark_path) end,
         whatsapp_payment_line = coalesce(p_whatsapp_payment_line, s.whatsapp_payment_line),
         whatsapp_delivery_line = coalesce(p_whatsapp_delivery_line, s.whatsapp_delivery_line),
         quantity_decimals = coalesce(p_quantity_decimals, s.quantity_decimals),
         page_border = coalesce(p_page_border, s.page_border),
         table_min_height = coalesce(p_table_min_height, s.table_min_height),
         arabic_header_digits = coalesce(p_arabic_header_digits, s.arabic_header_digits),
         receiver_signature = coalesce(p_receiver_signature, s.receiver_signature),
         qr_size_mm = coalesce(p_qr_size_mm, s.qr_size_mm),
         zatca_mode = coalesce(p_zatca_mode, s.zatca_mode),
         zatca_invoice_type = coalesce(p_zatca_invoice_type, s.zatca_invoice_type),
         seller_building_number = coalesce(p_seller_building_number, s.seller_building_number),
         seller_street = coalesce(p_seller_street, s.seller_street),
         seller_district = coalesce(p_seller_district, s.seller_district),
         seller_city = coalesce(p_seller_city, s.seller_city),
         seller_postal_code = coalesce(p_seller_postal_code, s.seller_postal_code)
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

create or replace function public.get_document_pdf_payload_v2(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_document public.documents;
  v_settings public.settings;
  v_salesman public.salesmen;
  v_author jsonb;
  v_lines jsonb;
  v_photos jsonb;
begin
  v_payload := public.get_document_pdf_payload(p_id, p_language);
  select * into v_document from public.documents as d where d.id = p_id;
  select * into v_settings from public.settings as s where s.id limit 1;
  if v_document.salesman_id is not null then
    select * into v_salesman from public.salesmen as s where s.id = v_document.salesman_id;
  end if;

  select jsonb_build_object(
           'name', coalesce(p.full_name, p.email, 'Admin'),
           'email', p.email
         )
    into v_author
    from public.profiles as p
   where p.id = v_document.created_by;

  select coalesce(jsonb_agg(
           to_jsonb(l) || jsonb_build_object(
             'image_path', (
               select pi.main_path
                 from public.product_images as pi
                where pi.product_id = l.product_id and pi.is_primary
                limit 1
             )
           )
           order by l.created_at, l.id
         ), '[]'::jsonb)
    into v_lines
    from public.document_lines as l
   where l.document_id = p_id;

  select coalesce(jsonb_agg(pi.main_path order by pi.sort_order, pi.created_at), '[]'::jsonb)
    into v_photos
    from public.product_images as pi
    join public.document_lines as l on l.product_id = pi.product_id
   where l.document_id = p_id;

  return v_payload || jsonb_build_object(
    'document', (v_payload -> 'document') || jsonb_build_object(
      'do_no', v_document.do_no,
      'lpo_no', v_document.lpo_no,
      'remarks', v_document.remarks,
      'zatca_qr', v_document.zatca_qr,
      'number_user_defined', v_document.number_user_defined,
      'show_photos', case when v_document.type = 'quotation' then v_document.show_photos else false end,
      'bank_box', v_document.bank_box,
      'receiver_signature', v_document.receiver_signature,
      'zatca_invoice_type', v_document.zatca_invoice_type,
      'buyer_building_number', v_document.buyer_building_number,
      'buyer_street', v_document.buyer_street,
      'buyer_district', v_document.buyer_district,
      'buyer_city', v_document.buyer_city,
      'buyer_postal_code', v_document.buyer_postal_code
    ),
    'lines', v_lines,
    'settings', (v_payload -> 'settings') || jsonb_build_object(
      'landline', v_settings.landline,
      'mobile', v_settings.mobile,
      'email', v_settings.email,
      'website', v_settings.website,
      'bank_account_name', v_settings.bank_account_name,
      'bank_name', v_settings.bank_name,
      'iban', v_settings.iban,
      'swift', v_settings.swift,
      'watermark_enabled', v_settings.watermark_enabled,
      'brand_tagline', v_settings.brand_tagline,
      'watermark_text', v_settings.watermark_text,
      'watermark_path', v_settings.watermark_path,
      'whatsapp_payment_line', v_settings.whatsapp_payment_line,
      'whatsapp_delivery_line', v_settings.whatsapp_delivery_line,
      'quantity_decimals', v_settings.quantity_decimals,
      'page_border', v_settings.page_border,
      'table_min_height', v_settings.table_min_height,
      'arabic_header_digits', v_settings.arabic_header_digits,
      'receiver_signature', v_settings.receiver_signature,
      'qr_size_mm', v_settings.qr_size_mm,
      'zatca_mode', v_settings.zatca_mode,
      'zatca_invoice_type', v_settings.zatca_invoice_type,
      'seller_building_number', v_settings.seller_building_number,
      'seller_street', v_settings.seller_street,
      'seller_district', v_settings.seller_district,
      'seller_city', v_settings.seller_city,
      'seller_postal_code', v_settings.seller_postal_code
    ),
    'salesman', case when v_salesman.id is null then 'null'::jsonb else to_jsonb(v_salesman) end,
    'prepared_by', coalesce(v_author, '{"name":"Admin","email":null}'::jsonb),
    'source', (v_payload -> 'source') || jsonb_build_object(
      'showPhotos', case when v_document.type = 'quotation' then v_document.show_photos else false end,
      'photoPaths', v_photos,
      'settingsUpdatedAt', v_settings.updated_at,
      'bankBox', v_document.bank_box,
      'receiverSignature', v_document.receiver_signature,
      'quantityDecimals', v_settings.quantity_decimals
    )
  );
end;
$$;

revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text, text, text, text, text, text, text, text, text, boolean, boolean, text, text, text, text, text, integer, boolean, boolean, boolean, boolean, numeric, text, text, text, text, text, text, text) from public;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text, text, text, text, text, text, text, text, text, boolean, boolean, text, text, text, text, text, integer, boolean, boolean, boolean, boolean, numeric, text, text, text, text, text, text, text) to authenticated;
revoke all on function public.get_document_pdf_payload_v2(uuid, text) from public;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to authenticated;

commit;


-- =============================================================================
-- Inline document number uniqueness check.
-- =============================================================================

begin;

create or replace function public.document_number_exists(
  p_type public.document_type,
  p_number text,
  p_exclude_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_number is null then return false; end if;

  return exists (
    select 1
      from public.documents as d
     where d.type = p_type
       and d.number = v_number
       and (p_exclude_id is null or d.id <> p_exclude_id)
  );
end;
$$;

revoke all on function public.document_number_exists(public.document_type, text, uuid) from public;
grant execute on function public.document_number_exists(public.document_type, text, uuid) to authenticated;

commit;


-- =============================================================================
-- Invoice lifecycle: transactional job outbox, four status tracks, credit note
-- links, payment reversals, document files and ZATCA status groundwork.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Tables and columns.
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'delivery_status' and typnamespace = 'public'::regnamespace) then
    create type public.delivery_status as enum ('not_delivered', 'partly_delivered', 'delivered');
  else
    alter type public.delivery_status add value if not exists 'partly_delivered';
  end if;
end
$$;

alter table public.documents
  add column if not exists payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid', 'part_paid', 'paid', 'overpaid')),
  add column if not exists balance numeric(14, 2) not null default 0,
  add column if not exists zatca_status text not null default 'not_applicable'
    check (zatca_status in ('not_applicable', 'pending', 'cleared', 'reported', 'rejected', 'warning'));

alter table public.payments
  add column if not exists is_reversal boolean not null default false,
  add column if not exists reversal_of uuid,
  add column if not exists reason text;

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null check (job_type in ('render_pdf', 'send_email', 'zatca_submit')),
  document_id uuid references public.documents (id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed', 'dead')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  next_run_at timestamptz not null default now(),
  last_error text,
  locked_by text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists jobs_claim_idx
  on public.jobs (status, next_run_at, created_at)
  where status in ('queued', 'failed');

create table if not exists public.credit_note_links (
  id uuid primary key default gen_random_uuid(),
  credit_note_id uuid not null references public.documents (id) on delete cascade,
  invoice_line_id uuid not null references public.document_lines (id) on delete restrict,
  quantity numeric(14, 2) not null check (quantity > 0),
  return_to_stock boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.document_files (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  path text not null,
  kind text not null check (kind in ('pdf', 'po_scan', 'delivery_proof')),
  sha256 text not null,
  size_bytes bigint not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.zatca_submissions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  uuid uuid not null,
  invoice_hash text not null,
  previous_hash text,
  counter bigint not null,
  xml_path text not null,
  response jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'cleared', 'reported', 'rejected', 'warning')),
  created_at timestamptz not null default now()
);

alter table public.settings
  add column if not exists share_link_minutes integer not null default 1440
    check (share_link_minutes between 5 and 10080),
  add column if not exists allow_overpayment boolean not null default false,
  add column if not exists credit_note_limit numeric(14, 2);

-- Normalise legacy payment statuses into the legal status track.
update public.documents
   set status = 'issued',
       payment_status = case
         when status = 'paid' then 'paid'
         when status = 'part_paid' then 'part_paid'
         else payment_status
       end
 where status in ('paid', 'part_paid');

update public.documents as d
   set balance = greatest(d.total - coalesce((
     select sum(p.amount) from public.payments as p where p.document_id = d.id
   ), 0), 0)
 where d.type = 'invoice';

-- -----------------------------------------------------------------------------
-- 2. Job helpers. Jobs are written by database triggers inside the issue
--    transaction, so an invoice and its work exist together or not at all.
-- -----------------------------------------------------------------------------
create or replace function public.enqueue_job(
  p_job_type text,
  p_document_id uuid,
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
     and j.document_id = p_document_id
     and j.status in ('queued', 'running', 'failed')
   limit 1;
  if found then return v_id; end if;

  insert into public.jobs (job_type, document_id, payload)
  values (p_job_type, p_document_id, coalesce(p_payload, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.document_job_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.type in ('invoice', 'credit_note')
     and new.status in ('issued', 'void') then
    perform public.enqueue_job('render_pdf', new.id, jsonb_build_object('documentId', new.id));
  elsif tg_op = 'UPDATE' and new.type in ('invoice', 'credit_note')
        and new.status in ('issued', 'void')
        and old.status <> new.status then
    perform public.enqueue_job('render_pdf', new.id, jsonb_build_object('documentId', new.id));
  end if;
  return null;
end;
$$;

drop trigger if exists documents_enqueue_jobs on public.documents;
create trigger documents_enqueue_jobs
  after insert or update on public.documents
  for each row execute function public.document_job_trigger();

create or replace function public.claim_jobs(p_worker text, p_limit integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.has_role('admin'::public.user_role) then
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
  if not public.has_role('admin'::public.user_role) then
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
  if not public.has_role('admin'::public.user_role) then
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
  update public.jobs
     set status = 'failed', next_run_at = now(), locked_by = null, locked_at = null,
         last_error = 'Requeued after worker timeout', updated_at = now()
   where status = 'running'
     and locked_at < now() - (greatest(coalesce(p_minutes, 15), 1) || ' minutes')::interval;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Payment status is derived from payment rows. Payments are never edited.
-- -----------------------------------------------------------------------------
create or replace function public.sync_payment_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document_id uuid := coalesce(new.document_id, old.document_id);
  v_paid numeric;
  v_total numeric;
begin
  if tg_op = 'DELETE' then return null; end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = v_document_id;
  select total into v_total from public.documents where id = v_document_id;
  if v_total is null then return null; end if;

  update public.documents as d
     set payment_status = case
           when v_paid <= 0 then 'unpaid'
           when v_paid >= d.total then 'paid'
           else 'part_paid'
         end,
         balance = greatest(d.total - v_paid, 0)
   where d.id = v_document_id;
  return null;
end;
$$;

drop trigger if exists payments_sync_status on public.payments;
create trigger payments_sync_status
  after insert on public.payments
  for each row execute function public.sync_payment_status();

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
  if v_document.type <> 'invoice' or v_document.status <> 'issued' then
    raise exception 'Payments require an issued invoice' using errcode = '23514';
  end if;

  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = p_document_id;
  if v_paid + p_amount > v_document.total
     and not (select allow_overpayment from public.settings where id) then
    raise exception 'Payment exceeds the outstanding balance' using errcode = '23514';
  end if;

  insert into public.payments (document_id, amount, method, reference, created_by)
  values (p_document_id, p_amount, p_method,
          nullif(btrim(coalesce(p_reference, '')), ''), auth.uid());

  select d.* into v_document from public.documents as d where d.id = p_document_id;
  return v_document;
end;
$$;

create or replace function public.reverse_payment(
  p_payment_id uuid,
  p_reason text
)
returns public.payments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.payments;
  v_reversal public.payments;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select * into v_source from public.payments where id = p_payment_id for update;
  if not found or v_source.is_reversal then
    raise exception 'Payment not found or already reversed' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.payments where reversal_of = p_payment_id) then
    raise exception 'Payment already reversed' using errcode = '23514';
  end if;

  insert into public.payments
    (document_id, amount, method, reference, created_by, is_reversal, reversal_of, reason)
  values
    (v_source.document_id, -v_source.amount, v_source.method,
     v_source.reference, auth.uid(), true, v_source.id, btrim(p_reason))
  returning * into v_reversal;
  return v_reversal;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Void and credit notes.
-- -----------------------------------------------------------------------------
create or replace function public.void_invoice(p_id uuid, p_reason text)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_line record;
  v_paid numeric;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' or v_document.status <> 'issued' then
    raise exception 'This invoice cannot be voided' using errcode = '23514';
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = p_id;
  if v_paid <> 0 then
    raise exception 'Reverse all payments before voiding' using errcode = '23514';
  end if;
  if v_document.zatca_status in ('cleared', 'reported') then
    raise exception 'A submitted invoice cannot be voided; use a credit note' using errcode = '23514';
  end if;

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
     set status = 'void',
         payment_status = 'unpaid',
         balance = 0,
         notes = coalesce(d.notes, '') || E'\nVoided: ' || btrim(p_reason)
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

drop function if exists public.create_credit_note(uuid, jsonb, text);

create or replace function public.create_credit_note(
  p_invoice_id uuid,
  p_lines jsonb,
  p_reason text,
  p_number text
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
  v_return boolean;
  v_credited numeric;
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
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
  if v_number is null then
    raise exception 'Credit note number is required' using errcode = '22023';
  end if;
  if exists (select 1 from public.documents where type = 'credit_note' and number = v_number) then
    raise exception 'Credit note number already used' using errcode = '23505';
  end if;
  if coalesce(jsonb_typeof(p_lines), '') <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'At least one line is required' using errcode = '22023';
  end if;

  select d.* into v_invoice from public.documents as d where d.id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
  if v_invoice.type <> 'invoice' or v_invoice.status <> 'issued' then
    raise exception 'Credit notes require an issued invoice' using errcode = '23514';
  end if;

  insert into public.documents
    (type, number, status, customer_id, original_document_id, issue_date, currency,
     notes, terms, created_by, number_user_defined)
  values
    ('credit_note', v_number, 'issued', v_invoice.customer_id, v_invoice.id,
     current_date, v_invoice.currency, btrim(p_reason), v_invoice.terms, auth.uid(), true)
  returning id into v_credit_id;

  v_count := jsonb_array_length(p_lines);
  for v_index in 0 .. v_count - 1 loop
    v_item := p_lines -> v_index;
    v_line_id := nullif(btrim(coalesce(v_item ->> 'line_id', '')), '')::uuid;
    v_quantity := (v_item ->> 'quantity')::numeric;
    v_return := coalesce((v_item ->> 'return_to_stock')::boolean, false);
    if v_line_id is null or v_quantity is null or v_quantity <= 0
       or v_quantity <> floor(v_quantity) then
      raise exception 'Invalid credit note line' using errcode = '22023';
    end if;
    select l.* into v_line from public.document_lines as l
     where l.id = v_line_id and l.document_id = p_invoice_id;
    if not found then raise exception 'Invoice line not found' using errcode = 'P0002'; end if;

    select coalesce(sum(c.quantity), 0) into v_credited
      from public.credit_note_links as c where c.invoice_line_id = v_line_id;
    if v_quantity + v_credited > v_line.quantity then
      raise exception 'Credit quantity exceeds the remaining invoiced quantity' using errcode = '23514';
    end if;

    insert into public.credit_note_links
      (credit_note_id, invoice_line_id, quantity, return_to_stock)
    values (v_credit_id, v_line_id, v_quantity, v_return);

    insert into public.document_lines
      (document_id, product_id, description, quantity, unit_price, discount,
       vat_rate, line_total, vat_category, vat_reason)
    values
      (v_credit_id, v_line.product_id, 'Credit: ' || v_line.description, v_quantity,
       v_line.unit_price, 0, v_line.vat_rate,
       round(v_quantity * v_line.unit_price * (1 + v_line.vat_rate / 100), 2),
       v_line.vat_category, v_line.vat_reason);

    if v_return then
      insert into public.stock_movements
        (product_id, change, type, reference, note, user_id)
      values
        (v_line.product_id, v_quantity::integer, 'return', v_number,
         'Credit note ' || v_number, auth.uid());
    end if;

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

-- -----------------------------------------------------------------------------
-- 5. Grants.
-- -----------------------------------------------------------------------------
revoke all on public.jobs from anon, authenticated;
grant select on public.jobs to authenticated;
revoke all on public.credit_note_links from anon, authenticated;
grant select on public.credit_note_links to authenticated;
revoke all on public.document_files from anon, authenticated;
grant select on public.document_files to authenticated;
revoke all on public.zatca_submissions from anon, authenticated;
grant select on public.zatca_submissions to authenticated;

revoke all on function public.claim_jobs(text, integer) from public;
grant execute on function public.claim_jobs(text, integer) to service_role;
revoke all on function public.complete_job(uuid) from public;
grant execute on function public.complete_job(uuid) to service_role;
revoke all on function public.fail_job(uuid, text) from public;
grant execute on function public.fail_job(uuid, text) to service_role;
revoke all on function public.requeue_stuck_jobs(integer) from public;
grant execute on function public.requeue_stuck_jobs(integer) to service_role;
revoke all on function public.reverse_payment(uuid, text) from public;
grant execute on function public.reverse_payment(uuid, text) to authenticated;
revoke all on function public.create_credit_note(uuid, jsonb, text, text) from public;
grant execute on function public.create_credit_note(uuid, jsonb, text, text) to authenticated;

commit;


-- =============================================================================
-- Support flags and service-role grants for the invoice lifecycle UI and worker.
-- =============================================================================

begin;

alter table public.documents
  add column if not exists print_copy boolean not null default false;

grant select, insert, update, delete on public.jobs to service_role;
grant select, insert, update, delete on public.document_files to service_role;
grant select, insert on public.credit_note_links to service_role;
grant select, insert on public.zatca_submissions to service_role;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to service_role;
grant execute on function public.enqueue_job(text, uuid, jsonb) to service_role;
grant execute on function public.record_payment(uuid, numeric, public.payment_method, text) to service_role;
grant execute on function public.reverse_payment(uuid, text) to service_role;

commit;


-- =============================================================================
-- One stored file per kind per document so PDF workers are idempotent.
-- =============================================================================

begin;

create unique index if not exists document_files_document_kind
  on public.document_files (document_id, kind);

commit;


-- =============================================================================
-- Invoice list: four status tracks, balance and richer server-side filters.
-- =============================================================================

begin;

drop function if exists public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer);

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
  p_offset integer default 0,
  p_payment_status text default null,
  p_delivery_status public.delivery_status default null,
  p_salesman_id uuid default null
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
           d.delivery_status, d.payment_status, d.balance, d.zatca_status,
           d.customer_id, d.version, d.valid_until, d.lpo_no,
           d.parent_document_id,
           coalesce(c.name, '') as customer_name,
           coalesce(c.name_ar, '') as customer_name_ar
      from public.documents as d
      join public.customers as c on c.id = d.customer_id
     where (p_type is null or d.type = p_type)
       and (p_status is null or d.status = p_status)
       and (p_customer_id is null or d.customer_id = p_customer_id)
       and (p_payment_status is null or d.payment_status = p_payment_status)
       and (p_delivery_status is null or d.delivery_status = p_delivery_status)
       and (p_salesman_id is null or d.salesman_id = p_salesman_id)
       and (v_search = '' or d.number ilike '%' || v_search || '%'
            or c.name ilike '%' || v_search || '%'
            or coalesce(d.lpo_no, '') ilike '%' || v_search || '%')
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
           'balance', balance,
           'payment_status', payment_status,
           'delivery_status', delivery_status,
           'zatca_status', zatca_status,
           'lpo_no', lpo_no,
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

revoke all on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer, text, public.delivery_status, uuid) from public;
grant execute on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer, text, public.delivery_status, uuid) to authenticated;

commit;


-- =============================================================================
-- Controlled flag for printing a COPY watermark on an existing document.
-- =============================================================================

begin;

create or replace function public.set_document_print_copy(p_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.documents as d
     set print_copy = coalesce(p_value, false)
   where d.id = p_id and d.type in ('invoice', 'quotation', 'credit_note');
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
end;
$$;

revoke all on function public.set_document_print_copy(uuid, boolean) from public;
grant execute on function public.set_document_print_copy(uuid, boolean) to authenticated;

commit;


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


-- Add quotation lifecycle status values before functions reference them.

begin;

do $$
begin
  alter type public.document_status add value if not exists 'superseded';
  alter type public.document_status add value if not exists 'converted';
end
$$;

commit;

-- =============================================================================
-- Quotation lifecycle: sent lock, versions, expiry, extensions, conversion
-- links and draft-only deletion.
-- =============================================================================

begin;

alter table public.documents
  add column if not exists is_current boolean not null default true,
  add column if not exists sent_at timestamptz,
  add column if not exists sent_via text,
  add column if not exists accepted_at timestamptz,
  add column if not exists accepted_note text,
  add column if not exists rejected_reason text,
  add column if not exists converted_invoice_id uuid,
  add column if not exists source_quotation_id uuid,
  add column if not exists follow_up_at timestamptz,
  add column if not exists payment_terms text,
  add column if not exists delivery_terms text;

alter table public.customers
  add column if not exists is_prospect boolean not null default false;

-- Invoice numbers stay unique. Quotations may repeat a number across versions.
alter table public.documents drop constraint if exists documents_number_unique;
create unique index if not exists documents_invoice_number_unique
  on public.documents (number) where type = 'invoice';
create unique index if not exists documents_credit_note_number_unique
  on public.documents (number) where type = 'credit_note';
create unique index if not exists documents_quotation_number_version_unique
  on public.documents (number, version) where type = 'quotation';

-- New job kinds for quotation work.
alter table public.jobs drop constraint if exists jobs_job_type_check;
alter table public.jobs add constraint jobs_job_type_check check (
  job_type in ('render_pdf', 'send_email', 'zatca_submit', 'expire_sweep',
               'follow_up_reminder', 'cleanup_previews')
);

-- Number checks ignore case and surrounding spaces.
create or replace function public.document_number_exists(
  p_type public.document_type,
  p_number text,
  p_exclude_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_number is null then return false; end if;

  return exists (
    select 1 from public.documents as d
     where d.type = p_type
       and lower(btrim(d.number)) = lower(v_number)
       and (p_exclude_id is null or d.id <> p_exclude_id)
  );
end;
$$;

-- Drafts may be saved without a number. Send requires one.
create or replace function public.create_quotation_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_number text := nullif(btrim(coalesce(p_meta ->> 'number', '')), '');
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be object' using errcode = '22023';
  end if;

  v_result := public.create_quotation(
    p_customer_id, p_lines, p_discount, p_notes, p_terms,
    p_valid_until, p_parent_id, p_version, v_number
  );
  v_id := (v_result ->> 'id')::uuid;

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number_user_defined = v_number is not null,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         show_photos = coalesce((p_meta ->> 'show_photos')::boolean, false),
         bank_box = coalesce((p_meta ->> 'bank_box')::boolean, true),
         receiver_signature = coalesce((p_meta ->> 'receiver_signature')::boolean, false),
         payment_terms = nullif(btrim(p_meta ->> 'payment_terms'), ''),
         delivery_terms = nullif(btrim(p_meta ->> 'delivery_terms'), ''),
         follow_up_at = nullif(p_meta ->> 'follow_up_at', '')::timestamptz
   where d.id = v_id;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_result ->> 'number');
end;
$$;

-- Send lock and outcome transitions.
create or replace function public.set_quotation_status(
  p_id uuid,
  p_status public.document_status,
  p_note text default null,
  p_via text default null
)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_missing_prices integer;
  v_line_count integer;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_status not in ('draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded', 'converted') then
    raise exception 'Invalid quotation status' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;

  if p_status = 'sent' and v_document.status = 'draft' then
    if nullif(btrim(coalesce(v_document.number, '')), '') is null then
      raise exception 'Quotation number is required before sending' using errcode = '22023';
    end if;
    if nullif(btrim(coalesce(v_document.customer_id::text, '')), '') is null then
      raise exception 'Customer is required before sending' using errcode = '22023';
    end if;
    select count(*), count(*) filter (where l.unit_price is null or l.unit_price = 0)
      into v_line_count, v_missing_prices
      from public.document_lines as l where l.document_id = p_id;
    if v_line_count = 0 then
      raise exception 'A quotation needs at least one line' using errcode = '22023';
    end if;
    if v_missing_prices > 0 then
      raise exception 'Price missing on % line(s)', v_missing_prices using errcode = '23514';
    end if;
    update public.documents as d
       set status = 'sent', sent_at = now(),
           sent_via = nullif(btrim(coalesce(p_via, '')), ''),
           is_current = true
     where d.id = p_id;
  elsif p_status = 'accepted' and v_document.status = 'sent' then
    update public.documents as d
       set status = 'accepted', accepted_at = now(),
           accepted_note = nullif(btrim(coalesce(p_note, '')), '')
     where d.id = p_id;
  elsif p_status = 'rejected' and v_document.status = 'sent' then
    if nullif(btrim(coalesce(p_note, '')), '') is null then
      raise exception 'A rejection reason is required' using errcode = '22023';
    end if;
    update public.documents as d
       set status = 'rejected', rejected_reason = btrim(p_note)
     where d.id = p_id;
  elsif p_status = 'expired' and v_document.status in ('sent', 'rejected') then
    update public.documents as d set status = 'expired' where d.id = p_id;
  elsif p_status = 'superseded' then
    update public.documents as d set status = 'superseded', is_current = false where d.id = p_id;
  elsif p_status = v_document.status then
    null;
  else
    raise exception 'Invalid status transition' using errcode = '23514';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id;
  return v_document;
end;
$$;

-- Revision keeps the number and adds a version. Old version is marked current
-- false only when the new version is sent.
drop function if exists public.revise_quotation(uuid, jsonb, numeric, text, text, date);

create or replace function public.revise_quotation(
  p_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.documents;
  v_result jsonb;
  v_new_id uuid;
  v_meta jsonb;
  v_number text;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_source from public.documents as d where d.id = p_id for update;
  if not found or v_source.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_source.status not in ('sent', 'rejected', 'expired', 'accepted', 'superseded') then
    raise exception 'Only a sent or closed quotation can be revised' using errcode = '23514';
  end if;

  v_number := v_source.number;
  v_meta := coalesce(p_meta, '{}'::jsonb) || jsonb_build_object('number', v_number);
  v_result := public.create_quotation_with_details(
    v_source.customer_id, p_lines, p_discount, p_notes, p_terms,
    p_valid_until, p_id, v_source.version + 1, v_meta
  );
  v_new_id := (v_result ->> 'id')::uuid;

  update public.documents as d
     set is_current = true
   where d.id = v_new_id;
  update public.documents as d
     set is_current = false
   where d.parent_document_id = p_id and d.id <> v_new_id;

  return v_result;
end;
$$;

-- Daily expiry sweep.
create or replace function public.expire_overdue_quotations()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not public.is_service_role() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  update public.documents as d
     set status = 'expired'
   where d.type = 'quotation'
     and d.status = 'sent'
     and d.valid_until is not null
     and d.valid_until < (now() at time zone 'Asia/Riyadh')::date;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Extend validity deliberately, keeping the old PDF immutable.
create or replace function public.extend_quotation_validity(
  p_id uuid,
  p_valid_until date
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
  if p_valid_until is null or p_valid_until <= current_date then
    raise exception 'Valid to must be a future date' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_document.status not in ('sent', 'expired') then
    raise exception 'Only sent or expired quotations can be extended' using errcode = '23514';
  end if;

  update public.documents as d
     set valid_until = p_valid_until,
         status = 'sent'
   where d.id = p_id
  returning d.* into v_document;
  perform public.enqueue_job('render_pdf', p_id, jsonb_build_object('documentId', p_id));
  return v_document;
end;
$$;

create or replace function public.delete_quotation_draft(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
begin
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_document.status <> 'draft' then
    raise exception 'Only draft quotations can be deleted' using errcode = '23514';
  end if;
  if v_document.created_by <> auth.uid()
     and not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  delete from public.documents where id = p_id;
end;
$$;

revoke all on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) from public;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
drop function if exists public.set_quotation_status(uuid, public.document_status);
revoke all on function public.set_quotation_status(uuid, public.document_status, text, text) from public;
grant execute on function public.set_quotation_status(uuid, public.document_status, text, text) to authenticated;
revoke all on function public.revise_quotation(uuid, jsonb, numeric, text, text, date, jsonb) from public;
grant execute on function public.revise_quotation(uuid, jsonb, numeric, text, text, date, jsonb) to authenticated;
revoke all on function public.expire_overdue_quotations() from public;
grant execute on function public.expire_overdue_quotations() to service_role;
revoke all on function public.extend_quotation_validity(uuid, date) from public;
grant execute on function public.extend_quotation_validity(uuid, date) to authenticated;
revoke all on function public.delete_quotation_draft(uuid) from public;
grant execute on function public.delete_quotation_draft(uuid) to authenticated;
revoke all on function public.document_number_exists(public.document_type, text, uuid) from public;
grant execute on function public.document_number_exists(public.document_type, text, uuid) to authenticated;

commit;


-- =============================================================================
-- Idempotent quotation to invoice conversion with two-way links and optional
-- price refresh.
-- =============================================================================

begin;

alter table public.documents
  add column if not exists request_id text;

create unique index if not exists documents_request_id_unique
  on public.documents (request_id) where request_id is not null;

drop function if exists public.convert_quotation_to_invoice(uuid, text, text);

create or replace function public.convert_quotation_to_invoice(
  p_id uuid,
  p_number text default null,
  p_lpo_no text default null,
  p_refresh_prices boolean default false,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quotation public.documents;
  v_lines jsonb;
  v_result jsonb;
  v_invoice_id uuid;
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if p_request_id is not null then
    select jsonb_build_object('id', d.id, 'number', d.number)
      into v_result
      from public.documents as d
     where d.request_id = p_request_id
     limit 1;
    if found then return v_result; end if;
  end if;

  select d.* into v_quotation from public.documents as d where d.id = p_id for update;
  if not found or v_quotation.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_quotation.status not in ('sent', 'accepted', 'expired') then
    raise exception 'This quotation cannot be converted' using errcode = '23514';
  end if;
  if v_quotation.converted_invoice_id is not null then
    select jsonb_build_object('id', d.id, 'number', d.number)
      into v_result from public.documents as d where d.id = v_quotation.converted_invoice_id;
    return v_result;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
            'product_id', l.product_id,
            'description', l.description,
            'quantity', l.quantity,
            'unit_price', case
              when p_refresh_prices then coalesce(p.unit_price, l.unit_price)
              else l.unit_price
            end,
            'discount', l.discount,
            'vat_rate', l.vat_rate,
            'vat_category', l.vat_category,
            'vat_reason', l.vat_reason
          ) order by l.created_at, l.id), '[]'::jsonb)
    into v_lines
    from public.document_lines as l
    left join public.products as p on p.id = l.product_id
   where l.document_id = p_id;

  v_result := public.create_invoice(
    p_customer_id => v_quotation.customer_id,
    p_lines => v_lines,
    p_discount => greatest(v_quotation.discount - (
      select coalesce(sum(l.discount), 0) from public.document_lines as l
       where l.document_id = p_id
    ), 0),
    p_notes => v_quotation.notes,
    p_terms => coalesce(nullif(btrim(coalesce(v_quotation.payment_terms, '')), ''), v_quotation.terms),
    p_issue => false,
    p_number => v_number
  );
  v_invoice_id := (v_result ->> 'id')::uuid;

  update public.documents as d
     set lpo_no = nullif(btrim(coalesce(p_lpo_no, '')), ''),
         source_quotation_id = p_id,
         request_id = p_request_id
   where d.id = v_invoice_id;

  update public.documents as d
     set converted_invoice_id = v_invoice_id,
         status = 'converted'
   where d.id = p_id;

  return v_result;
end;
$$;

revoke all on function public.convert_quotation_to_invoice(uuid, text, text, boolean, text) from public;
grant execute on function public.convert_quotation_to_invoice(uuid, text, text, boolean, text) to authenticated;

commit;


-- =============================================================================
-- Quotation list fields and current-version filter.
-- =============================================================================

begin;

drop function if exists public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer, text, public.delivery_status, uuid);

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
  p_offset integer default 0,
  p_payment_status text default null,
  p_delivery_status public.delivery_status default null,
  p_salesman_id uuid default null,
  p_is_current boolean default null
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
           d.delivery_status, d.payment_status, d.balance, d.zatca_status,
           d.customer_id, d.version, d.is_current, d.valid_until, d.sent_at,
           d.follow_up_at, d.converted_invoice_id, d.lpo_no,
           d.parent_document_id,
           coalesce(c.name, '') as customer_name,
           coalesce(c.name_ar, '') as customer_name_ar
      from public.documents as d
      join public.customers as c on c.id = d.customer_id
     where (p_type is null or d.type = p_type)
       and (p_status is null or d.status = p_status)
       and (p_customer_id is null or d.customer_id = p_customer_id)
       and (p_payment_status is null or d.payment_status = p_payment_status)
       and (p_delivery_status is null or d.delivery_status = p_delivery_status)
       and (p_salesman_id is null or d.salesman_id = p_salesman_id)
       and (p_is_current is null or p_type <> 'quotation' or d.is_current = p_is_current)
       and (v_search = '' or d.number ilike '%' || v_search || '%'
            or c.name ilike '%' || v_search || '%'
            or coalesce(d.lpo_no, '') ilike '%' || v_search || '%')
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
           'balance', balance,
           'payment_status', payment_status,
           'delivery_status', delivery_status,
           'zatca_status', zatca_status,
           'lpo_no', lpo_no,
           'version', version,
           'is_current', is_current,
           'valid_until', valid_until,
           'sent_at', sent_at,
           'follow_up_at', follow_up_at,
           'converted_invoice_id', converted_invoice_id,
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

revoke all on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer, text, public.delivery_status, uuid, boolean) from public;
grant execute on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer, text, public.delivery_status, uuid, boolean) to authenticated;

commit;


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


-- Service-side workers need to read documents for expiry and reminders.

begin;

grant select, update on public.documents to service_role;
grant select on public.document_lines to service_role;
grant select on public.customers to service_role;
grant select on public.salesmen to service_role;

notify pgrst, 'reload schema';

commit;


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


-- Block Send and Issue until the company profile is complete.

begin;

create or replace function public.documents_require_company_profile()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  s public.settings;
begin
  if not (
    (tg_op = 'INSERT' and new.type in ('invoice', 'credit_note') and new.status = 'issued')
    or (tg_op = 'INSERT' and new.type = 'quotation' and new.status = 'sent')
    or (tg_op = 'UPDATE' and new.status is distinct from old.status
        and ((new.type in ('invoice', 'credit_note') and new.status = 'issued')
             or (new.type = 'quotation' and new.status = 'sent')))
  ) then
    return new;
  end if;

  perform public.assert_company_profile_complete();

  select * into s from public.settings where id limit 1;
  if new.bank_box
     and nullif(btrim(coalesce(s.bank_account_name, '')), '') is null then
    raise exception 'Bank account name is required when the bank box is enabled' using errcode = '23514';
  end if;
  if new.bank_box
     and nullif(btrim(coalesce(s.bank_name, '')), '') is null then
    raise exception 'Bank name is required when the bank box is enabled' using errcode = '23514';
  end if;
  if new.bank_box
     and nullif(btrim(coalesce(s.iban, '')), '') is null then
    raise exception 'IBAN is required when the bank box is enabled' using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists documents_require_company_profile on public.documents;
create trigger documents_require_company_profile
  before insert or update of status, bank_box on public.documents
  for each row execute function public.documents_require_company_profile();

commit;


-- Arabic digits stay Latin until the owner decides otherwise.

begin;

alter table public.settings alter column arabic_header_digits set default false;
update public.settings set arabic_header_digits = false where id;

commit;


-- Stop copying or reading barcode in application database functions.
-- Columns are intentionally kept for now.

begin;

create or replace function public.create_invoice_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_issue boolean default true,
  p_due_date date default null,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_number text := nullif(btrim(coalesce(p_meta ->> 'number', '')), '');
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be object' using errcode = '22023';
  end if;
  if v_number is null then
    raise exception 'Invoice number is required' using errcode = '22023';
  end if;
  if (select require_customer_vat_for_invoice from public.settings where id)
     and not public.has_role('admin'::public.user_role)
     and coalesce(btrim((select c.vat_number from public.customers as c where c.id = p_customer_id)), '') = '' then
    raise exception 'Customer VAT number is required' using errcode = '23514';
  end if;

  v_result := public.create_invoice(
    p_customer_id, p_lines, p_discount, p_notes, p_terms, p_issue, p_due_date, v_number
  );
  v_id := (v_result ->> 'id')::uuid;

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number_user_defined = true,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false),
         bank_box = coalesce((p_meta ->> 'bank_box')::boolean, false),
         receiver_signature = coalesce((p_meta ->> 'receiver_signature')::boolean, false),
         zatca_invoice_type = nullif(btrim(p_meta ->> 'zatca_invoice_type'), '')
   where d.id = v_id;

  return jsonb_build_object('id', v_id, 'number', v_number);
end;
$$;

create or replace function public.create_quotation_with_details(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_id uuid;
  v_number text := nullif(btrim(coalesce(p_meta ->> 'number', '')), '');
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be object' using errcode = '22023';
  end if;

  v_result := public.create_quotation(
    p_customer_id, p_lines, p_discount, p_notes, p_terms,
    p_valid_until, p_parent_id, p_version, v_number
  );
  v_id := (v_result ->> 'id')::uuid;

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number_user_defined = v_number is not null,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         show_photos = coalesce((p_meta ->> 'show_photos')::boolean, false),
         bank_box = coalesce((p_meta ->> 'bank_box')::boolean, true),
         receiver_signature = coalesce((p_meta ->> 'receiver_signature')::boolean, false),
         payment_terms = nullif(btrim(p_meta ->> 'payment_terms'), ''),
         delivery_terms = nullif(btrim(p_meta ->> 'delivery_terms'), ''),
         follow_up_at = nullif(p_meta ->> 'follow_up_at', '')::timestamptz
   where d.id = v_id;

  return jsonb_build_object('id', v_id, 'number', v_result ->> 'number');
end;
$$;

drop function if exists public.admin_create_product_with_codes(text, text, text, text, text, numeric, integer);
create or replace function public.admin_create_product_with_codes(
  p_brand text,
  p_name text,
  p_sku text default null,
  p_unit text default 'PCS',
  p_unit_price numeric default null,
  p_opening_quantity integer default 0
)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.products;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(btrim(p_unit), '') = '' then
    raise exception 'Unit is required' using errcode = '22023';
  end if;
  select public.admin_create_product(
    p_brand => p_brand,
    p_name => p_name,
    p_sku => p_sku,
    p_unit_price => p_unit_price,
    p_opening_quantity => p_opening_quantity
  ) into v_result;
  update public.products as p set unit = btrim(p_unit)
   where p.id = v_result.id returning p.* into v_result;
  return v_result;
end;
$$;

drop function if exists public.admin_update_product_codes(uuid, text, text);
create or replace function public.admin_update_product_unit(p_id uuid, p_unit text)
returns public.products
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.products;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(btrim(p_unit), '') = '' then
    raise exception 'Unit is required' using errcode = '22023';
  end if;
  select p.* into v_result from public.products as p where p.id = p_id for update;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  if v_result.archived_at is not null then
    raise exception 'Archived products cannot be edited' using errcode = '23514';
  end if;
  update public.products as p set unit = btrim(p_unit)
   where p.id = p_id returning p.* into v_result;
  return v_result;
end;
$$;

grant execute on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) to authenticated;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
grant execute on function public.admin_create_product_with_codes(text, text, text, text, numeric, integer) to authenticated;
grant execute on function public.admin_update_product_unit(uuid, text) to authenticated;

commit;


-- Printed delivery statement at the end of invoices and quotations.
-- Fix the settings audit trigger, which wrote a non-uuid literal into audit_log.

begin;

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
      ('settings', '00000000-0000-0000-0000-000000000001'::uuid, 'UPDATE', v_old, v_new, auth.uid());
  end if;
  return new;
end;
$$;

update public.settings
   set whatsapp_delivery_line = 'GOODS DELIVERED FROM DAMMAM INVENTORY'
 where id;

commit;

-- The account form must write every field through the admin RPC.
-- Direct updates on settings are blocked by RLS.

begin;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean, text, text, text, text, text, integer, boolean,
  boolean, boolean, boolean, numeric, text, text, text, text, text, text, text
);

create or replace function public.admin_update_settings(
  p_low_stock_threshold integer default null,
  p_vat_rate numeric default null,
  p_currency text default null,
  p_company_name text default null,
  p_company_name_ar text default null,
  p_address text default null,
  p_vat_number text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms text default null,
  p_allow_negative_stock boolean default null,
  p_zatca_enabled boolean default null,
  p_logo_path text default null,
  p_bank_details text default null,
  p_landline text default null,
  p_mobile text default null,
  p_email text default null,
  p_website text default null,
  p_bank_account_name text default null,
  p_bank_name text default null,
  p_iban text default null,
  p_swift text default null,
  p_watermark_enabled boolean default null,
  p_require_customer_vat_for_invoice boolean default null,
  p_brand_tagline text default null,
  p_watermark_text text default null,
  p_watermark_path text default null,
  p_whatsapp_payment_line text default null,
  p_whatsapp_delivery_line text default null,
  p_quantity_decimals integer default null,
  p_page_border boolean default null,
  p_table_min_height boolean default null,
  p_arabic_header_digits boolean default null,
  p_receiver_signature boolean default null,
  p_qr_size_mm numeric default null,
  p_zatca_mode text default null,
  p_zatca_invoice_type text default null,
  p_seller_building_number text default null,
  p_seller_street text default null,
  p_seller_district text default null,
  p_seller_city text default null,
  p_seller_postal_code text default null,
  p_country text default null,
  p_tagline_ar text default null,
  p_signatory_name text default null,
  p_signatory_title text default null,
  p_stamp_path text default null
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
  if p_quantity_decimals is not null and p_quantity_decimals not between 0 and 3 then
    raise exception 'Quantity decimals must be between 0 and 3' using errcode = '22023';
  end if;
  if p_qr_size_mm is not null and p_qr_size_mm not between 20 and 40 then
    raise exception 'QR size must be between 20 and 40 mm' using errcode = '22023';
  end if;
  if p_zatca_mode is not null and p_zatca_mode not in ('off', 'optional', 'mandatory') then
    raise exception 'Invalid ZATCA mode' using errcode = '22023';
  end if;
  if p_zatca_invoice_type is not null and p_zatca_invoice_type not in ('standard', 'simplified') then
    raise exception 'Invalid ZATCA invoice type' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate = coalesce(p_vat_rate, s.vat_rate),
         currency = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name = coalesce(p_company_name, s.company_name),
         company_name_ar = coalesce(p_company_name_ar, s.company_name_ar),
         address = coalesce(p_address, s.address),
         vat_number = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms = coalesce(p_terms, s.terms),
         allow_negative_stock = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled = coalesce(p_zatca_enabled, s.zatca_enabled),
         logo_path = case when p_logo_path = '' then null else coalesce(p_logo_path, s.logo_path) end,
         bank_details = coalesce(p_bank_details, s.bank_details),
         landline = coalesce(p_landline, s.landline),
         mobile = coalesce(p_mobile, s.mobile),
         email = coalesce(p_email, s.email),
         website = coalesce(p_website, s.website),
         bank_account_name = coalesce(p_bank_account_name, s.bank_account_name),
         bank_name = coalesce(p_bank_name, s.bank_name),
         iban = coalesce(p_iban, s.iban),
         swift = coalesce(p_swift, s.swift),
         watermark_enabled = coalesce(p_watermark_enabled, s.watermark_enabled),
         require_customer_vat_for_invoice = coalesce(
           p_require_customer_vat_for_invoice, s.require_customer_vat_for_invoice
         ),
         brand_tagline = coalesce(p_brand_tagline, s.brand_tagline),
         watermark_text = coalesce(p_watermark_text, s.watermark_text),
         watermark_path = case when p_watermark_path = '' then null else coalesce(p_watermark_path, s.watermark_path) end,
         whatsapp_payment_line = coalesce(p_whatsapp_payment_line, s.whatsapp_payment_line),
         whatsapp_delivery_line = coalesce(p_whatsapp_delivery_line, s.whatsapp_delivery_line),
         quantity_decimals = coalesce(p_quantity_decimals, s.quantity_decimals),
         page_border = coalesce(p_page_border, s.page_border),
         table_min_height = coalesce(p_table_min_height, s.table_min_height),
         arabic_header_digits = coalesce(p_arabic_header_digits, s.arabic_header_digits),
         receiver_signature = coalesce(p_receiver_signature, s.receiver_signature),
         qr_size_mm = coalesce(p_qr_size_mm, s.qr_size_mm),
         zatca_mode = coalesce(p_zatca_mode, s.zatca_mode),
         zatca_invoice_type = coalesce(p_zatca_invoice_type, s.zatca_invoice_type),
         seller_building_number = coalesce(p_seller_building_number, s.seller_building_number),
         seller_street = coalesce(p_seller_street, s.seller_street),
         seller_district = coalesce(p_seller_district, s.seller_district),
         seller_city = coalesce(p_seller_city, s.seller_city),
         seller_postal_code = coalesce(p_seller_postal_code, s.seller_postal_code),
         country = coalesce(nullif(btrim(p_country), ''), s.country),
         tagline_ar = coalesce(p_tagline_ar, s.tagline_ar),
         signatory_name = coalesce(p_signatory_name, s.signatory_name),
         signatory_title = coalesce(p_signatory_title, s.signatory_title),
         stamp_path = case when p_stamp_path = '' then null else coalesce(p_stamp_path, s.stamp_path) end
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean, text, text, text, text, text, integer, boolean,
  boolean, boolean, boolean, numeric, text, text, text, text, text, text, text,
  text, text, text, text, text
) from public;
grant execute on function public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean, text, text, text, text, text, integer, boolean,
  boolean, boolean, boolean, numeric, text, text, text, text, text, text, text,
  text, text, text, text, text
) to authenticated;

commit;

-- Fix invoice creation: the status CASE expression must resolve to the enum type.

create or replace function public.create_invoice(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_issue boolean default true,
  p_due_date date default null,
  p_number text default null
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

  v_number := nullif(btrim(coalesce(p_number, '')), '');
  if exists (
    select 1 from public.documents as d
     where d.type = 'invoice' and d.number = v_number
  ) then
    raise exception 'Invoice number already used' using errcode = '23505';
  end if;

  select c.* into v_customer from public.customers as c where c.id = p_customer_id;
  if not found then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  if p_discount is null or p_discount < 0 then
    raise exception 'Discount cannot be negative' using errcode = '22023';
  end if;

  select s.vat_rate, s.currency, s.allow_negative_stock
    into v_default_vat, v_currency, v_allow_negative
    from public.settings as s where s.id limit 1;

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
    if coalesce(v_line ->> 'vat_category', 'standard') not in ('standard', 'zero_rated', 'exempt') then
      raise exception 'Invalid VAT category' using errcode = '22023';
    end if;
    if v_line ->> 'vat_category' in ('zero_rated', 'exempt')
       and nullif(btrim(coalesce(v_line ->> 'vat_reason', '')), '') is null then
      raise exception 'VAT reason is required for zero-rated and exempt lines' using errcode = '22023';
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

  for v_product_id in
    select distinct nullif(btrim(coalesce(line ->> 'product_id', '')), '')::uuid
      from jsonb_array_elements(p_lines) as lines(line)
     order by 1
  loop
    select p.quantity into v_available
      from public.products as p where p.id = v_product_id for update;
    if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  end loop;

  if v_number is null then
    select seq.next_number into v_next
      from public.number_sequences as seq where seq.doc_type = 'invoice' for update;
    update public.number_sequences as seq
       set next_number = v_next + 1
     where seq.doc_type = 'invoice';
    v_number := public.format_document_number('invoice'::public.document_type, v_next);
  end if;

  insert into public.documents
    (type, number, status, customer_id, issue_date, due_date, currency,
     notes, terms, created_by)
  values
    ('invoice'::public.document_type,
     v_number,
     case when p_issue
       then 'issued'::public.document_status
       else 'draft'::public.document_status
     end,
     p_customer_id, current_date, p_due_date, v_currency,
     nullif(btrim(coalesce(p_notes, '')), ''),
     coalesce(nullif(btrim(coalesce(p_terms, '')), ''), (select terms from public.settings where id)),
     auth.uid())
  returning id into v_document_id;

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
      (document_id, product_id, description, quantity, unit_price, discount,
       vat_rate, line_total, vat_category, vat_reason)
    values
      (v_document_id, v_product_id,
       coalesce(nullif(btrim(coalesce(v_line ->> 'description', '')), ''),
                (select name from public.products where id = v_product_id)),
       v_quantity, v_price, v_line_discount, v_vat_rate, v_line_total,
       coalesce(v_line ->> 'vat_category', 'standard'),
       nullif(btrim(coalesce(v_line ->> 'vat_reason', '')), ''));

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

revoke all on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date, text) from public;
grant execute on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date, text) to authenticated;


-- Remove the legacy admin_update_settings overload so named-argument calls
-- such as p_logo_path are not ambiguous.

begin;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text
);

commit;


-- Editable Arabic address for the Arabic header of printed documents.

begin;

alter table public.settings
  add column if not exists address_ar text;

create or replace function public.admin_update_company_arabic(
  p_address_ar text default null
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

  update public.settings as s
     set address_ar = nullif(btrim(coalesce(p_address_ar, '')), '')
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_update_company_arabic(text) from public;
grant execute on function public.admin_update_company_arabic(text) to authenticated;

commit;


-- Overpayment must be visible as its own payment status.

create or replace function public.sync_payment_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document_id uuid := coalesce(new.document_id, old.document_id);
  v_paid numeric;
  v_total numeric;
begin
  if tg_op = 'DELETE' then return null; end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = v_document_id;
  select total into v_total from public.documents where id = v_document_id;
  if v_total is null then return null; end if;

  update public.documents as d
     set payment_status = case
           when v_paid <= 0 then 'unpaid'
           when v_paid > d.total then 'overpaid'
           when v_paid >= d.total then 'paid'
           else 'part_paid'
         end,
         balance = greatest(d.total - v_paid, 0)
   where d.id = v_document_id;
  return null;
end;
$$;


-- Invoice balance and payment status must include credit notes.
-- Refunds are negative reversal payments.

begin;

alter table public.documents
  add column if not exists credit_note_total numeric(14, 2) not null default 0,
  add column if not exists refund_due numeric(14, 2) not null default 0;

alter table public.documents drop constraint if exists documents_payment_status_check;
alter table public.documents
  add constraint documents_payment_status_check
  check (payment_status in ('unpaid', 'part_paid', 'paid', 'overpaid', 'credit_balance'));

alter table public.payments drop constraint if exists payments_amount_check;
alter table public.payments
  add constraint payments_amount_check
  check (amount > 0 or (amount < 0 and is_reversal));

create or replace function public.sync_invoice_balance(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total numeric(14, 2);
  v_paid numeric(14, 2);
  v_credited numeric(14, 2);
  v_applied numeric(14, 2);
begin
  select d.total into v_total
    from public.documents as d
   where d.id = p_invoice_id and d.type = 'invoice';
  if v_total is null then return; end if;

  select coalesce(sum(p.amount), 0) into v_paid
    from public.payments as p
   where p.document_id = p_invoice_id;

  select coalesce(sum(l.line_total), 0) into v_credited
    from public.documents as d
    join public.document_lines as l on l.document_id = d.id
   where d.type = 'credit_note'
     and d.original_document_id = p_invoice_id
     and d.status <> 'void';

  v_applied := v_paid + v_credited;

  update public.documents as d
     set credit_note_total = v_credited,
         refund_due = greatest(v_applied - v_total, 0),
         balance = greatest(v_total - v_applied, 0),
         payment_status = case
           when v_applied <= 0 then 'unpaid'
           when v_paid > v_total then 'overpaid'
           when v_applied > v_total then 'credit_balance'
           when v_applied >= v_total then 'paid'
           else 'part_paid'
         end
   where d.id = p_invoice_id;
end;
$$;

create or replace function public.payments_sync_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document_id uuid := coalesce(new.document_id, old.document_id);
begin
  perform public.sync_invoice_balance(v_document_id);
  return null;
end;
$$;

drop trigger if exists payments_sync_status on public.payments;
create trigger payments_sync_status
  after insert or update or delete on public.payments
  for each row execute function public.payments_sync_status();

create or replace function public.credit_note_lines_sync_balance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document_id uuid := coalesce(new.document_id, old.document_id);
  v_invoice_id uuid;
begin
  select d.original_document_id into v_invoice_id
    from public.documents as d
   where d.id = v_document_id and d.type = 'credit_note';
  if v_invoice_id is not null then
    perform public.sync_invoice_balance(v_invoice_id);
  end if;
  return null;
end;
$$;

drop trigger if exists credit_note_lines_sync_balance on public.document_lines;
create trigger credit_note_lines_sync_balance
  after insert or update or delete on public.document_lines
  for each row execute function public.credit_note_lines_sync_balance();

create or replace function public.record_refund(
  p_invoice_id uuid,
  p_amount numeric,
  p_method public.payment_method,
  p_reference text default null
)
returns public.payments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_result public.payments;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Refund amount must be positive' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d
   where d.id = p_invoice_id and d.type = 'invoice' for update;
  if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
  if v_document.refund_due < p_amount then
    raise exception 'Refund exceeds the available credit' using errcode = '23514';
  end if;

  insert into public.payments
    (document_id, amount, method, reference, created_by, is_reversal, reason)
  values
    (p_invoice_id, -p_amount, p_method,
     nullif(btrim(coalesce(p_reference, '')), ''), auth.uid(), true,
     'Refund of customer credit')
  returning * into v_result;
  return v_result;
end;
$$;

do $$
declare
  v_row record;
begin
  for v_row in select id from public.documents where type = 'invoice' loop
    perform public.sync_invoice_balance(v_row.id);
  end loop;
end $$;

revoke all on function public.sync_invoice_balance(uuid) from public;
revoke all on function public.record_refund(uuid, numeric, public.payment_method, text) from public;
grant execute on function public.record_refund(uuid, numeric, public.payment_method, text) to authenticated;

commit;


-- Fix record_refund returning clause.

create or replace function public.record_refund(
  p_invoice_id uuid,
  p_amount numeric,
  p_method public.payment_method,
  p_reference text default null
)
returns public.payments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_result public.payments;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Refund amount must be positive' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d
   where d.id = p_invoice_id and d.type = 'invoice' for update;
  if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
  if v_document.refund_due < p_amount then
    raise exception 'Refund exceeds the available credit' using errcode = '23514';
  end if;

  insert into public.payments
    (document_id, amount, method, reference, created_by, is_reversal, reason)
  values
    (p_invoice_id, -p_amount, p_method,
     nullif(btrim(coalesce(p_reference, '')), ''), auth.uid(), true,
     'Refund of customer credit')
  returning * into v_result;
  return v_result;
end;
$$;

revoke all on function public.record_refund(uuid, numeric, public.payment_method, text) from public;
grant execute on function public.record_refund(uuid, numeric, public.payment_method, text) to authenticated;


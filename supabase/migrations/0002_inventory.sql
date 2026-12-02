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

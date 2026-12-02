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

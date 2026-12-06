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

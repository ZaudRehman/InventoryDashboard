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

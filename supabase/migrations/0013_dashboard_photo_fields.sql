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

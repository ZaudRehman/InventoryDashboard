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

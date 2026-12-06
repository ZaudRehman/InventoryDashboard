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

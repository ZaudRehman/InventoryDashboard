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

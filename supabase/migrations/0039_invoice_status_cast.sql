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

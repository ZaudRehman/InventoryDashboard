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

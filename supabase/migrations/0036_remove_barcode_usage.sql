-- Stop copying or reading barcode in application database functions.
-- Columns are intentionally kept for now.

begin;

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
     set number_user_defined = v_number is not null,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         show_photos = coalesce((p_meta ->> 'show_photos')::boolean, false),
         bank_box = coalesce((p_meta ->> 'bank_box')::boolean, true),
         receiver_signature = coalesce((p_meta ->> 'receiver_signature')::boolean, false),
         payment_terms = nullif(btrim(p_meta ->> 'payment_terms'), ''),
         delivery_terms = nullif(btrim(p_meta ->> 'delivery_terms'), ''),
         follow_up_at = nullif(p_meta ->> 'follow_up_at', '')::timestamptz
   where d.id = v_id;

  return jsonb_build_object('id', v_id, 'number', v_result ->> 'number');
end;
$$;

drop function if exists public.admin_create_product_with_codes(text, text, text, text, text, numeric, integer);
create or replace function public.admin_create_product_with_codes(
  p_brand text,
  p_name text,
  p_sku text default null,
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
  update public.products as p set unit = btrim(p_unit)
   where p.id = v_result.id returning p.* into v_result;
  return v_result;
end;
$$;

drop function if exists public.admin_update_product_codes(uuid, text, text);
create or replace function public.admin_update_product_unit(p_id uuid, p_unit text)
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
  update public.products as p set unit = btrim(p_unit)
   where p.id = p_id returning p.* into v_result;
  return v_result;
end;
$$;

grant execute on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) to authenticated;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
grant execute on function public.admin_create_product_with_codes(text, text, text, text, numeric, integer) to authenticated;
grant execute on function public.admin_update_product_unit(uuid, text) to authenticated;

commit;

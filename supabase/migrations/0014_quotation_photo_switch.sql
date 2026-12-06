-- =============================================================================
-- Per-quotation switch for product photos in generated PDFs.
-- Requires 0012 and 0013.
-- =============================================================================

begin;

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
  v_old_number text;
  v_new_number text;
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
    p_valid_until, p_parent_id, p_version
  );
  v_id := (v_result ->> 'id')::uuid;
  v_old_number := v_result ->> 'number';
  v_new_number := coalesce(nullif(btrim(p_meta ->> 'number'), ''), v_old_number);

  if p_meta ? 'salesman_id' and nullif(btrim(p_meta ->> 'salesman_id'), '') is not null then
    v_salesman_id := (p_meta ->> 'salesman_id')::uuid;
    if not exists (select 1 from public.salesmen as s where s.id = v_salesman_id and s.active) then
      raise exception 'Salesman not found' using errcode = 'P0002';
    end if;
  end if;

  update public.documents as d
     set number = v_new_number,
         number_user_defined = v_new_number <> v_old_number,
         do_no = nullif(btrim(p_meta ->> 'do_no'), ''),
         lpo_no = nullif(btrim(p_meta ->> 'lpo_no'), ''),
         remarks = nullif(btrim(p_meta ->> 'remarks'), ''),
         salesman_id = v_salesman_id,
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false),
         show_photos = coalesce((p_meta ->> 'show_photos')::boolean, false)
   where d.id = v_id;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_new_number);
end;
$$;

create or replace function public.set_document_photos(p_id uuid, p_show boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_type public.document_type;
  v_status public.document_status;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select d.type, d.status into v_type, v_status
    from public.documents as d where d.id = p_id;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_type <> 'quotation' then
    raise exception 'Photos are only available on quotations' using errcode = '23514';
  end if;
  if v_status = 'void' then
    raise exception 'Void quotations cannot be changed' using errcode = '23514';
  end if;

  update public.documents as d set show_photos = coalesce(p_show, false) where d.id = p_id;
end;
$$;

revoke all on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) from public;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
revoke all on function public.set_document_photos(uuid, boolean) from public;
grant execute on function public.set_document_photos(uuid, boolean) to authenticated;

commit;

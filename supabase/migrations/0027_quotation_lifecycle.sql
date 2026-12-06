-- =============================================================================
-- Quotation lifecycle: sent lock, versions, expiry, extensions, conversion
-- links and draft-only deletion.
-- =============================================================================

begin;

alter table public.documents
  add column if not exists is_current boolean not null default true,
  add column if not exists sent_at timestamptz,
  add column if not exists sent_via text,
  add column if not exists accepted_at timestamptz,
  add column if not exists accepted_note text,
  add column if not exists rejected_reason text,
  add column if not exists converted_invoice_id uuid,
  add column if not exists source_quotation_id uuid,
  add column if not exists follow_up_at timestamptz,
  add column if not exists payment_terms text,
  add column if not exists delivery_terms text;

alter table public.customers
  add column if not exists is_prospect boolean not null default false;

-- Invoice numbers stay unique. Quotations may repeat a number across versions.
alter table public.documents drop constraint if exists documents_number_unique;
create unique index if not exists documents_invoice_number_unique
  on public.documents (number) where type = 'invoice';
create unique index if not exists documents_credit_note_number_unique
  on public.documents (number) where type = 'credit_note';
create unique index if not exists documents_quotation_number_version_unique
  on public.documents (number, version) where type = 'quotation';

-- New job kinds for quotation work.
alter table public.jobs drop constraint if exists jobs_job_type_check;
alter table public.jobs add constraint jobs_job_type_check check (
  job_type in ('render_pdf', 'send_email', 'zatca_submit', 'expire_sweep',
               'follow_up_reminder', 'cleanup_previews')
);

-- Number checks ignore case and surrounding spaces.
create or replace function public.document_number_exists(
  p_type public.document_type,
  p_number text,
  p_exclude_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_number is null then return false; end if;

  return exists (
    select 1 from public.documents as d
     where d.type = p_type
       and lower(btrim(d.number)) = lower(v_number)
       and (p_exclude_id is null or d.id <> p_exclude_id)
  );
end;
$$;

-- Drafts may be saved without a number. Send requires one.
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

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_result ->> 'number');
end;
$$;

-- Send lock and outcome transitions.
create or replace function public.set_quotation_status(
  p_id uuid,
  p_status public.document_status,
  p_note text default null,
  p_via text default null
)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_missing_prices integer;
  v_line_count integer;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_status not in ('draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded', 'converted') then
    raise exception 'Invalid quotation status' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;

  if p_status = 'sent' and v_document.status = 'draft' then
    if nullif(btrim(coalesce(v_document.number, '')), '') is null then
      raise exception 'Quotation number is required before sending' using errcode = '22023';
    end if;
    if nullif(btrim(coalesce(v_document.customer_id::text, '')), '') is null then
      raise exception 'Customer is required before sending' using errcode = '22023';
    end if;
    select count(*), count(*) filter (where l.unit_price is null or l.unit_price = 0)
      into v_line_count, v_missing_prices
      from public.document_lines as l where l.document_id = p_id;
    if v_line_count = 0 then
      raise exception 'A quotation needs at least one line' using errcode = '22023';
    end if;
    if v_missing_prices > 0 then
      raise exception 'Price missing on % line(s)', v_missing_prices using errcode = '23514';
    end if;
    update public.documents as d
       set status = 'sent', sent_at = now(),
           sent_via = nullif(btrim(coalesce(p_via, '')), ''),
           is_current = true
     where d.id = p_id;
  elsif p_status = 'accepted' and v_document.status = 'sent' then
    update public.documents as d
       set status = 'accepted', accepted_at = now(),
           accepted_note = nullif(btrim(coalesce(p_note, '')), '')
     where d.id = p_id;
  elsif p_status = 'rejected' and v_document.status = 'sent' then
    if nullif(btrim(coalesce(p_note, '')), '') is null then
      raise exception 'A rejection reason is required' using errcode = '22023';
    end if;
    update public.documents as d
       set status = 'rejected', rejected_reason = btrim(p_note)
     where d.id = p_id;
  elsif p_status = 'expired' and v_document.status in ('sent', 'rejected') then
    update public.documents as d set status = 'expired' where d.id = p_id;
  elsif p_status = 'superseded' then
    update public.documents as d set status = 'superseded', is_current = false where d.id = p_id;
  elsif p_status = v_document.status then
    null;
  else
    raise exception 'Invalid status transition' using errcode = '23514';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id;
  return v_document;
end;
$$;

-- Revision keeps the number and adds a version. Old version is marked current
-- false only when the new version is sent.
drop function if exists public.revise_quotation(uuid, jsonb, numeric, text, text, date);

create or replace function public.revise_quotation(
  p_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_meta jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.documents;
  v_result jsonb;
  v_new_id uuid;
  v_meta jsonb;
  v_number text;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_source from public.documents as d where d.id = p_id for update;
  if not found or v_source.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_source.status not in ('sent', 'rejected', 'expired', 'accepted', 'superseded') then
    raise exception 'Only a sent or closed quotation can be revised' using errcode = '23514';
  end if;

  v_number := v_source.number;
  v_meta := coalesce(p_meta, '{}'::jsonb) || jsonb_build_object('number', v_number);
  v_result := public.create_quotation_with_details(
    v_source.customer_id, p_lines, p_discount, p_notes, p_terms,
    p_valid_until, p_id, v_source.version + 1, v_meta
  );
  v_new_id := (v_result ->> 'id')::uuid;

  update public.documents as d
     set is_current = true
   where d.id = v_new_id;
  update public.documents as d
     set is_current = false
   where d.parent_document_id = p_id and d.id <> v_new_id;

  return v_result;
end;
$$;

-- Daily expiry sweep.
create or replace function public.expire_overdue_quotations()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not public.is_service_role() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  update public.documents as d
     set status = 'expired'
   where d.type = 'quotation'
     and d.status = 'sent'
     and d.valid_until is not null
     and d.valid_until < (now() at time zone 'Asia/Riyadh')::date;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Extend validity deliberately, keeping the old PDF immutable.
create or replace function public.extend_quotation_validity(
  p_id uuid,
  p_valid_until date
)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_valid_until is null or p_valid_until <= current_date then
    raise exception 'Valid to must be a future date' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_document.status not in ('sent', 'expired') then
    raise exception 'Only sent or expired quotations can be extended' using errcode = '23514';
  end if;

  update public.documents as d
     set valid_until = p_valid_until,
         status = 'sent'
   where d.id = p_id
  returning d.* into v_document;
  perform public.enqueue_job('render_pdf', p_id, jsonb_build_object('documentId', p_id));
  return v_document;
end;
$$;

create or replace function public.delete_quotation_draft(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
begin
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_document.status <> 'draft' then
    raise exception 'Only draft quotations can be deleted' using errcode = '23514';
  end if;
  if v_document.created_by <> auth.uid()
     and not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  delete from public.documents where id = p_id;
end;
$$;

revoke all on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) from public;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
drop function if exists public.set_quotation_status(uuid, public.document_status);
revoke all on function public.set_quotation_status(uuid, public.document_status, text, text) from public;
grant execute on function public.set_quotation_status(uuid, public.document_status, text, text) to authenticated;
revoke all on function public.revise_quotation(uuid, jsonb, numeric, text, text, date, jsonb) from public;
grant execute on function public.revise_quotation(uuid, jsonb, numeric, text, text, date, jsonb) to authenticated;
revoke all on function public.expire_overdue_quotations() from public;
grant execute on function public.expire_overdue_quotations() to service_role;
revoke all on function public.extend_quotation_validity(uuid, date) from public;
grant execute on function public.extend_quotation_validity(uuid, date) to authenticated;
revoke all on function public.delete_quotation_draft(uuid) from public;
grant execute on function public.delete_quotation_draft(uuid) to authenticated;
revoke all on function public.document_number_exists(public.document_type, text, uuid) from public;
grant execute on function public.document_number_exists(public.document_type, text, uuid) to authenticated;

commit;

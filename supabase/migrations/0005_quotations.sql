-- =============================================================================
-- Quotations - separate numbering, lifecycle, revisions, conversion, snapshots.
-- Requires 0001-0004.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Additional document link and immutable snapshots
-- -----------------------------------------------------------------------------
alter table public.documents
  add column if not exists parent_document_id uuid references public.documents (id) on delete restrict;

create table if not exists public.document_snapshots (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  data        jsonb not null,
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users (id) on delete set null
);
create index if not exists document_snapshots_document_idx
  on public.document_snapshots (document_id, created_at desc);

create or replace function public.save_document_snapshot(
  p_document_id uuid,
  p_data jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_data), '') <> 'object' then
    raise exception 'Snapshot data must be an object' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_document_id;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type not in ('quotation', 'invoice') then
    raise exception 'Snapshots are only for invoices and quotations' using errcode = '23514';
  end if;

  insert into public.document_snapshots (document_id, data, created_by)
  values (p_document_id, p_data, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.get_document_snapshot(p_document_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select s.data
  from public.document_snapshots as s
  where s.document_id = p_document_id
    and public.is_active_user()
  order by s.created_at desc, s.id desc
  limit 1;
$$;

-- -----------------------------------------------------------------------------
-- 2. Quotation creation and lifecycle
-- -----------------------------------------------------------------------------
create or replace function public.create_quotation(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null,
  p_parent_id uuid default null,
  p_version integer default 1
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
    if not exists (select 1 from public.products as p where p.id = v_product_id and p.is_active) then
      raise exception 'Product not found' using errcode = 'P0002';
    end if;
    v_total_net := v_total_net + (v_quantity * v_price - v_discount);
  end loop;

  if p_discount > v_total_net then
    raise exception 'Discount exceeds the quotation value' using errcode = '22023';
  end if;

  select seq.next_number into v_next
    from public.number_sequences as seq where seq.doc_type = 'quotation' for update;
  update public.number_sequences as seq
     set next_number = v_next + 1 where seq.doc_type = 'quotation';
  v_number := public.format_document_number('quotation'::public.document_type, v_next);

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
      (document_id, product_id, description, quantity, unit_price, discount, vat_rate, line_total)
    values
      (v_document_id, v_product_id, v_description, v_quantity, v_price,
       v_discount, v_vat_rate, v_line_net + v_line_vat);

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

create or replace function public.duplicate_quotation(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.documents;
  v_lines jsonb;
  v_result jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_source from public.documents as d where d.id = p_id;
  if not found or v_source.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', l.product_id,
           'description', l.description,
           'quantity', l.quantity,
           'unit_price', l.unit_price,
           'discount', l.discount,
           'vat_rate', l.vat_rate
         ) order by l.created_at, l.id), '[]'::jsonb)
    into v_lines
    from public.document_lines as l where l.document_id = p_id;

  v_result := public.create_quotation(
    p_customer_id => v_source.customer_id,
    p_lines => v_lines,
    p_discount => greatest(v_source.discount - (
      select coalesce(sum(l.discount), 0) from public.document_lines as l
       where l.document_id = p_id
    ), 0),
    p_notes => v_source.notes,
    p_terms => v_source.terms,
    p_valid_until => v_source.valid_until,
    p_parent_id => v_source.id,
    p_version => 1
  );
  return v_result;
end;
$$;

create or replace function public.revise_quotation(
  p_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_valid_until date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.documents;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_source from public.documents as d where d.id = p_id;
  if not found or v_source.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;

  return public.create_quotation(
    p_customer_id => v_source.customer_id,
    p_lines => p_lines,
    p_discount => p_discount,
    p_notes => p_notes,
    p_terms => p_terms,
    p_valid_until => p_valid_until,
    p_parent_id => v_source.id,
    p_version => v_source.version + 1
  );
end;
$$;

create or replace function public.set_quotation_status(
  p_id uuid,
  p_status public.document_status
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
  if p_status not in ('draft', 'sent', 'accepted', 'rejected', 'expired') then
    raise exception 'Invalid quotation status' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found or v_document.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_document.status = 'void' then
    raise exception 'Void quotations cannot change status' using errcode = '23514';
  end if;

  if not (
    (v_document.status = 'draft' and p_status = 'sent')
    or (v_document.status = 'sent' and p_status in ('accepted', 'rejected', 'expired', 'draft'))
    or (v_document.status in ('accepted', 'rejected', 'expired') and p_status in ('sent', 'draft'))
    or p_status = v_document.status
  ) then
    raise exception 'Invalid status transition' using errcode = '23514';
  end if;

  update public.documents as d
     set status = p_status
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

-- Convert to a draft invoice: reuses the atomic invoice function, then links
-- the invoice back to the quotation and marks the quotation accepted.
create or replace function public.convert_quotation_to_invoice(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quotation public.documents;
  v_lines jsonb;
  v_result jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_quotation from public.documents as d where d.id = p_id for update;
  if not found or v_quotation.type <> 'quotation' then
    raise exception 'Quotation not found' using errcode = 'P0002';
  end if;
  if v_quotation.status not in ('draft', 'sent', 'accepted') then
    raise exception 'This quotation cannot be converted' using errcode = '23514';
  end if;
  if exists (select 1 from public.documents as d where d.parent_document_id = p_id
              and d.type = 'invoice') then
    raise exception 'This quotation already has an invoice' using errcode = '23514';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', l.product_id,
           'description', l.description,
           'quantity', l.quantity,
           'unit_price', l.unit_price,
           'discount', l.discount,
           'vat_rate', l.vat_rate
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
    p_issue => false
  );

  update public.documents as d
     set parent_document_id = p_id
   where d.id = (v_result ->> 'id')::uuid;
  update public.documents as d
     set status = 'accepted'
   where d.id = p_id;

  return v_result;
end;
$$;

-- Company logo path is stored in settings; extend the settings RPC cleanly.
drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean
);
drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text
);

create or replace function public.admin_update_settings(
  p_low_stock_threshold     integer default null,
  p_vat_rate                numeric default null,
  p_currency                text default null,
  p_company_name            text default null,
  p_company_name_ar         text default null,
  p_address                 text default null,
  p_vat_number              text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms                   text default null,
  p_allow_negative_stock    boolean default null,
  p_zatca_enabled           boolean default null,
  p_logo_path               text default null,
  p_bank_details            text default null
)
returns public.settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.settings;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_low_stock_threshold is not null and p_low_stock_threshold < 0 then
    raise exception 'Low-stock threshold cannot be negative' using errcode = '22023';
  end if;
  if p_vat_rate is not null and (p_vat_rate < 0 or p_vat_rate > 100) then
    raise exception 'VAT rate must be between 0 and 100' using errcode = '22023';
  end if;
  if p_quotation_validity_days is not null and p_quotation_validity_days <= 0 then
    raise exception 'Validity must be at least one day' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold     = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate                = coalesce(p_vat_rate, s.vat_rate),
         currency                = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name            = coalesce(p_company_name, s.company_name),
         company_name_ar         = coalesce(p_company_name_ar, s.company_name_ar),
         address                 = coalesce(p_address, s.address),
         vat_number              = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms                   = coalesce(p_terms, s.terms),
         allow_negative_stock    = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled           = coalesce(p_zatca_enabled, s.zatca_enabled),
         logo_path               = case when p_logo_path = '' then null
                                        else coalesce(p_logo_path, s.logo_path) end,
         bank_details            = coalesce(p_bank_details, s.bank_details)
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Include version/validity in the document list
-- -----------------------------------------------------------------------------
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
  p_offset integer default 0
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
           d.delivery_status, d.customer_id, d.version, d.valid_until,
           d.parent_document_id,
           coalesce(c.name, '') as customer_name,
           coalesce(c.name_ar, '') as customer_name_ar
      from public.documents as d
      join public.customers as c on c.id = d.customer_id
     where (p_type is null or d.type = p_type)
       and (p_status is null or d.status = p_status)
       and (p_customer_id is null or d.customer_id = p_customer_id)
       and (v_search = '' or d.number ilike '%' || v_search || '%'
            or c.name ilike '%' || v_search || '%')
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
           'delivery_status', delivery_status,
           'version', version, 'valid_until', valid_until,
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

-- Company logo storage for printed documents.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'company-assets',
  'company-assets',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
   set public = excluded.public,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "company_assets_read" on storage.objects;
create policy "company_assets_read"
  on storage.objects for select to authenticated
  using (bucket_id = 'company-assets' and public.is_active_user());

drop policy if exists "company_assets_write" on storage.objects;
create policy "company_assets_write"
  on storage.objects for all to authenticated
  using (bucket_id = 'company-assets' and public.has_role('admin'::public.user_role))
  with check (bucket_id = 'company-assets' and public.has_role('admin'::public.user_role));

-- -----------------------------------------------------------------------------
-- 4. Grants and RLS
-- -----------------------------------------------------------------------------
revoke all on public.document_snapshots from anon, authenticated;
grant select on public.document_snapshots to authenticated;
alter table public.document_snapshots enable row level security;

drop policy if exists "document_snapshots_select_active" on public.document_snapshots;
create policy "document_snapshots_select_active"
  on public.document_snapshots for select to authenticated
  using (public.is_active_user());

revoke all on function public.save_document_snapshot(uuid, jsonb) from public;
revoke all on function public.get_document_snapshot(uuid) from public;
revoke all on function public.create_quotation(uuid, jsonb, numeric, text, text, date, uuid, integer) from public;
revoke all on function public.duplicate_quotation(uuid) from public;
revoke all on function public.revise_quotation(uuid, jsonb, numeric, text, text, date) from public;
revoke all on function public.set_quotation_status(uuid, public.document_status) from public;
revoke all on function public.convert_quotation_to_invoice(uuid) from public;

grant execute on function public.save_document_snapshot(uuid, jsonb) to authenticated;
grant execute on function public.get_document_snapshot(uuid) to authenticated;
grant execute on function public.create_quotation(uuid, jsonb, numeric, text, text, date, uuid, integer) to authenticated;
grant execute on function public.duplicate_quotation(uuid) to authenticated;
grant execute on function public.revise_quotation(uuid, jsonb, numeric, text, text, date) to authenticated;
grant execute on function public.set_quotation_status(uuid, public.document_status) to authenticated;
grant execute on function public.convert_quotation_to_invoice(uuid) to authenticated;

revoke all on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) from public;
grant execute on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) to authenticated;

revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text) from public;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text) to authenticated;

commit;

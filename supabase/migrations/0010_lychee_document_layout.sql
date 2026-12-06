-- LYCHEE-style document layouts: user-entered numbers, salesmen, extra
-- reference fields, barcode/unit snapshots and optional ZATCA on bills.
-- Requires 0001-0009.

begin;

alter table public.products
  add column if not exists barcode text,
  add column if not exists unit text not null default 'PCS';

alter table public.document_lines
  add column if not exists barcode text,
  add column if not exists unit text not null default 'PCS';

alter table public.documents
  add column if not exists number_user_defined boolean not null default false,
  add column if not exists do_no text,
  add column if not exists lpo_no text,
  add column if not exists remarks text,
  add column if not exists zatca_qr boolean not null default false,
  add column if not exists salesman_id uuid;

alter table public.settings
  add column if not exists landline text,
  add column if not exists mobile text,
  add column if not exists email text,
  add column if not exists website text,
  add column if not exists bank_account_name text,
  add column if not exists bank_name text,
  add column if not exists iban text,
  add column if not exists swift text,
  add column if not exists watermark_enabled boolean not null default false,
  add column if not exists require_customer_vat_for_invoice boolean not null default false;

create table if not exists public.salesmen (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.documents
  drop constraint if exists documents_salesman_fkey;
alter table public.documents
  add constraint documents_salesman_fkey foreign key (salesman_id)
  references public.salesmen (id) on delete set null;

revoke all on public.salesmen from anon, authenticated;
grant select on public.salesmen to authenticated;
alter table public.salesmen enable row level security;
drop policy if exists "salesmen_select_active" on public.salesmen;
create policy "salesmen_select_active" on public.salesmen
  for select to authenticated using (public.is_active_user() and active);

create or replace function public.admin_upsert_salesman(
  p_id uuid default null,
  p_name text default null,
  p_phone text default null,
  p_active boolean default null
)
returns public.salesmen
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_result public.salesmen;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_id is null then
    if v_name is null then raise exception 'Name is required' using errcode = '22023'; end if;
    insert into public.salesmen (name, phone, active)
    values (v_name, nullif(btrim(coalesce(p_phone, '')), ''), coalesce(p_active, true))
    returning * into v_result;
  else
    update public.salesmen as s
       set name = coalesce(v_name, s.name),
           phone = coalesce(nullif(btrim(coalesce(p_phone, '')), ''), s.phone),
           active = coalesce(p_active, s.active)
     where s.id = p_id
    returning * into v_result;
    if not found then raise exception 'Salesman not found' using errcode = 'P0002'; end if;
  end if;
  return v_result;
end;
$$;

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
  v_old_number text;
  v_new_number text;
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be an object' using errcode = '22023';
  end if;

  if (select require_customer_vat_for_invoice from public.settings where id)
     and not public.has_role('admin'::public.user_role)
     and coalesce(btrim((select c.vat_number from public.customers as c where c.id = p_customer_id)), '') = '' then
    raise exception 'Customer VAT number is required' using errcode = '23514';
  end if;

  v_result := public.create_invoice(
    p_customer_id, p_lines, p_discount, p_notes, p_terms, p_issue, p_due_date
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
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false)
   where d.id = v_id;

  if v_new_number <> v_old_number then
    update public.stock_movements as m
       set reference = v_new_number,
           note = 'Invoice ' || v_new_number
     where m.document_id = v_id;
  end if;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_new_number);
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
  v_old_number text;
  v_new_number text;
  v_salesman_id uuid;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_meta), '') <> 'object' then
    raise exception 'Metadata must be an object' using errcode = '22023';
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
         zatca_qr = coalesce((p_meta ->> 'zatca_qr')::boolean, false)
   where d.id = v_id;

  update public.document_lines as l
     set barcode = p.barcode,
         unit = p.unit
    from public.products as p
   where l.document_id = v_id and l.product_id = p.id;

  return jsonb_build_object('id', v_id, 'number', v_new_number);
end;
$$;

create or replace function public.get_document_pdf_payload_v2(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_document public.documents;
  v_settings public.settings;
  v_salesman public.salesmen;
begin
  v_payload := public.get_document_pdf_payload(p_id, p_language);
  select * into v_document from public.documents as d where d.id = p_id;
  select * into v_settings from public.settings as s where s.id limit 1;
  if v_document.salesman_id is not null then
    select * into v_salesman from public.salesmen as s where s.id = v_document.salesman_id;
  end if;

  return v_payload || jsonb_build_object(
    'document', (v_payload -> 'document') || jsonb_build_object(
      'do_no', v_document.do_no,
      'lpo_no', v_document.lpo_no,
      'remarks', v_document.remarks,
      'zatca_qr', v_document.zatca_qr,
      'number_user_defined', v_document.number_user_defined
    ),
    'settings', (v_payload -> 'settings') || jsonb_build_object(
      'landline', v_settings.landline,
      'mobile', v_settings.mobile,
      'email', v_settings.email,
      'website', v_settings.website,
      'bank_account_name', v_settings.bank_account_name,
      'bank_name', v_settings.bank_name,
      'iban', v_settings.iban,
      'swift', v_settings.swift,
      'watermark_enabled', v_settings.watermark_enabled
    ),
    'salesman', case when v_salesman.id is null then 'null'::jsonb else to_jsonb(v_salesman) end
  );
end;
$$;

create or replace function public.admin_update_settings(
  p_low_stock_threshold integer default null,
  p_vat_rate numeric default null,
  p_currency text default null,
  p_company_name text default null,
  p_company_name_ar text default null,
  p_address text default null,
  p_vat_number text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms text default null,
  p_allow_negative_stock boolean default null,
  p_zatca_enabled boolean default null,
  p_logo_path text default null,
  p_bank_details text default null,
  p_landline text default null,
  p_mobile text default null,
  p_email text default null,
  p_website text default null,
  p_bank_account_name text default null,
  p_bank_name text default null,
  p_iban text default null,
  p_swift text default null,
  p_watermark_enabled boolean default null,
  p_require_customer_vat_for_invoice boolean default null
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
     set low_stock_threshold = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate = coalesce(p_vat_rate, s.vat_rate),
         currency = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name = coalesce(p_company_name, s.company_name),
         company_name_ar = coalesce(p_company_name_ar, s.company_name_ar),
         address = coalesce(p_address, s.address),
         vat_number = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms = coalesce(p_terms, s.terms),
         allow_negative_stock = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled = coalesce(p_zatca_enabled, s.zatca_enabled),
         logo_path = case when p_logo_path = '' then null else coalesce(p_logo_path, s.logo_path) end,
         bank_details = coalesce(p_bank_details, s.bank_details),
         landline = coalesce(p_landline, s.landline),
         mobile = coalesce(p_mobile, s.mobile),
         email = coalesce(p_email, s.email),
         website = coalesce(p_website, s.website),
         bank_account_name = coalesce(p_bank_account_name, s.bank_account_name),
         bank_name = coalesce(p_bank_name, s.bank_name),
         iban = coalesce(p_iban, s.iban),
         swift = coalesce(p_swift, s.swift),
         watermark_enabled = coalesce(p_watermark_enabled, s.watermark_enabled),
         require_customer_vat_for_invoice = coalesce(
           p_require_customer_vat_for_invoice, s.require_customer_vat_for_invoice
         )
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_upsert_salesman(uuid, text, text, boolean) from public;
grant execute on function public.admin_upsert_salesman(uuid, text, text, boolean) to authenticated;
revoke all on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) from public;
grant execute on function public.create_invoice_with_details(uuid, jsonb, numeric, text, text, boolean, date, jsonb) to authenticated;
revoke all on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) from public;
grant execute on function public.create_quotation_with_details(uuid, jsonb, numeric, text, text, date, uuid, integer, jsonb) to authenticated;
revoke all on function public.get_document_pdf_payload_v2(uuid, text) from public;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to authenticated;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text, text, text, text, text, text, text, text, text, boolean, boolean) to authenticated;

commit;

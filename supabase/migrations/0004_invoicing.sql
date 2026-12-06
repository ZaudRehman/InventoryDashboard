-- =============================================================================
-- Invoicing - customers, atomic document creation, numbering, stock deduction,
-- payments, delivery, credit notes and voids.
-- Requires 0001, 0002, 0003.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Types and tables
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'document_type' and typnamespace = 'public'::regnamespace) then
    create type public.document_type as enum ('invoice', 'quotation', 'credit_note');
  end if;
  if not exists (select 1 from pg_type where typname = 'document_status' and typnamespace = 'public'::regnamespace) then
    create type public.document_status as enum
      ('draft', 'issued', 'paid', 'part_paid', 'void', 'sent', 'accepted', 'rejected', 'expired');
  end if;
  if not exists (select 1 from pg_type where typname = 'delivery_status' and typnamespace = 'public'::regnamespace) then
    create type public.delivery_status as enum ('not_delivered', 'delivered');
  end if;
  if not exists (select 1 from pg_type where typname = 'payment_method' and typnamespace = 'public'::regnamespace) then
    create type public.payment_method as enum ('cash', 'bank_transfer', 'card', 'cheque');
  end if;
end
$$;

create table if not exists public.customers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  name_ar    text,
  vat_number text,
  address    text,
  phone      text,
  email      text,
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customers_name_not_blank check (btrim(name) <> ''),
  constraint customers_email_format check (
    email is null or email ~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$'
  )
);
create index if not exists customers_name_idx on public.customers (lower(name));

create table if not exists public.number_sequences (
  doc_type    public.document_type primary key,
  next_number bigint not null default 1 check (next_number > 0)
);
insert into public.number_sequences (doc_type, next_number)
values ('invoice', 1), ('quotation', 1), ('credit_note', 1)
on conflict (doc_type) do nothing;

create table if not exists public.documents (
  id                  uuid primary key default gen_random_uuid(),
  type                public.document_type not null,
  number              text not null,
  status              public.document_status not null default 'draft',
  customer_id         uuid not null references public.customers (id) on delete restrict,
  original_document_id uuid references public.documents (id) on delete restrict,
  issue_date          date not null default current_date,
  due_date            date,
  valid_until         date,
  currency            text not null default 'SAR',
  subtotal            numeric(14, 2) not null default 0,
  discount            numeric(14, 2) not null default 0,
  vat_amount          numeric(14, 2) not null default 0,
  total               numeric(14, 2) not null default 0,
  notes               text,
  terms               text,
  delivery_status     public.delivery_status not null default 'not_delivered',
  delivered_at        timestamptz,
  delivery_remarks    text,
  version             integer not null default 1,
  created_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint documents_number_unique unique (type, number)
);
create index if not exists documents_type_status_idx
  on public.documents (type, status, issue_date desc);
create index if not exists documents_customer_idx on public.documents (customer_id);

create table if not exists public.document_lines (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  product_id  uuid not null references public.products (id) on delete restrict,
  description text not null,
  quantity    numeric(12, 3) not null check (quantity > 0),
  unit_price  numeric(14, 2) not null check (unit_price >= 0),
  discount    numeric(14, 2) not null default 0 check (discount >= 0),
  vat_rate    numeric(5, 2) not null default 15 check (vat_rate >= 0 and vat_rate <= 100),
  line_total  numeric(14, 2) not null,
  created_at  timestamptz not null default now()
);
create index if not exists document_lines_document_idx
  on public.document_lines (document_id);

create table if not exists public.payments (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  amount      numeric(14, 2) not null check (amount > 0),
  method      public.payment_method not null,
  paid_at     timestamptz not null default now(),
  reference   text,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists payments_document_idx on public.payments (document_id);

drop trigger if exists documents_set_updated_at on public.documents;
create trigger documents_set_updated_at
  before update on public.documents
  for each row execute function public.set_updated_at();

drop trigger if exists customers_set_updated_at on public.customers;
create trigger customers_set_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();

create or replace function public.audit_document_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if tg_op = 'UPDATE' then
    insert into public.audit_log (table_name, record_id, action, old_values, new_values, user_id)
    values ('documents', new.id, 'UPDATE', to_jsonb(old), to_jsonb(new), v_actor);
    return new;
  end if;
  if tg_op = 'INSERT' then
    insert into public.audit_log (table_name, record_id, action, new_values, user_id)
    values ('documents', new.id, 'INSERT', to_jsonb(new), v_actor);
    return new;
  end if;
  insert into public.audit_log (table_name, record_id, action, old_values, user_id)
  values ('documents', old.id, 'DELETE', to_jsonb(old), v_actor);
  return old;
end;
$$;

drop trigger if exists documents_audit on public.documents;
create trigger documents_audit
  after insert or update or delete on public.documents
  for each row execute function public.audit_document_changes();

-- -----------------------------------------------------------------------------
-- 2. Numbering and settings
-- -----------------------------------------------------------------------------
create or replace function public.format_document_number(
  p_type public.document_type,
  p_number bigint
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_formats jsonb;
  v_format text;
  v_token text;
begin
  select s.document_number_formats into v_formats from public.settings as s where s.id limit 1;
  v_format := coalesce(v_formats ->> p_type::text, p_type::text || '-{0000}');
  v_token := substring(v_format from '\{0+\}');
  if v_token is null then return v_format || p_number::text; end if;
  return replace(v_format, v_token, lpad(p_number::text, char_length(v_token) - 2, '0'));
end;
$$;

alter table public.settings
  add column if not exists zatca_enabled boolean not null default false;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text, boolean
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
  p_zatca_enabled           boolean default null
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
         zatca_enabled           = coalesce(p_zatca_enabled, s.zatca_enabled)
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Customers
-- -----------------------------------------------------------------------------
create or replace function public.create_customer(
  p_name text,
  p_name_ar text default null,
  p_vat_number text default null,
  p_address text default null,
  p_phone text default null,
  p_email text default null,
  p_notes text default null
)
returns public.customers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.customers;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_name is null or char_length(v_name) > 200 then
    raise exception 'Customer name is required and must be under 200 characters' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then
    raise exception 'Invalid email address' using errcode = '22023';
  end if;

  insert into public.customers (name, name_ar, vat_number, address, phone, email, notes)
  values (
    v_name,
    nullif(btrim(coalesce(p_name_ar, '')), ''),
    nullif(btrim(coalesce(p_vat_number, '')), ''),
    nullif(btrim(coalesce(p_address, '')), ''),
    nullif(btrim(coalesce(p_phone, '')), ''),
    v_email,
    nullif(btrim(coalesce(p_notes, '')), '')
  )
  returning * into v_result;
  return v_result;
end;
$$;

create or replace function public.update_customer(
  p_id uuid,
  p_name text default null,
  p_name_ar text default null,
  p_vat_number text default null,
  p_address text default null,
  p_phone text default null,
  p_email text default null,
  p_notes text default null
)
returns public.customers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.customers;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_name is not null and v_name is null then
    raise exception 'Customer name cannot be blank' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then
    raise exception 'Invalid email address' using errcode = '22023';
  end if;

  update public.customers as c
     set name       = coalesce(v_name, c.name),
         name_ar    = coalesce(nullif(btrim(coalesce(p_name_ar, '')), ''), c.name_ar),
         vat_number = coalesce(nullif(btrim(coalesce(p_vat_number, '')), ''), c.vat_number),
         address    = coalesce(nullif(btrim(coalesce(p_address, '')), ''), c.address),
         phone      = coalesce(nullif(btrim(coalesce(p_phone, '')), ''), c.phone),
         email      = coalesce(v_email, c.email),
         notes      = coalesce(p_notes, c.notes)
   where c.id = p_id
  returning c.* into v_result;
  if not found then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Atomic invoice creation
--    One transaction: lock sequence -> number -> document -> lines -> stock.
--    Any failure rolls all of it back, including the sequence increment.
-- -----------------------------------------------------------------------------
create or replace function public.create_invoice(
  p_customer_id uuid,
  p_lines jsonb,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_issue boolean default true,
  p_due_date date default null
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

  select c.* into v_customer from public.customers as c where c.id = p_customer_id;
  if not found then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  if p_discount is null or p_discount < 0 then
    raise exception 'Discount cannot be negative' using errcode = '22023';
  end if;

  select s.vat_rate, s.currency, s.allow_negative_stock
    into v_default_vat, v_currency, v_allow_negative
    from public.settings as s where s.id limit 1;

  -- Validate all lines first and compute the taxable base.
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
    v_net := v_quantity * v_price - v_line_discount;
    if v_net < 0 then
      raise exception 'Line discount exceeds the line value' using errcode = '22023';
    end if;
    v_total_net := v_total_net + v_net;
  end loop;

  if p_discount > v_total_net then
    raise exception 'Invoice discount exceeds the invoice value' using errcode = '22023';
  end if;

  -- Lock every product in a deterministic order so concurrent invoices cannot
  -- deadlock by locking the same products in different orders.
  for v_product_id in
    select distinct nullif(btrim(coalesce(line ->> 'product_id', '')), '')::uuid
      from jsonb_array_elements(p_lines) as lines(line)
     order by 1
  loop
    select p.quantity into v_available
      from public.products as p where p.id = v_product_id for update;
    if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  end loop;

  -- Number assignment: the row lock serialises all creators and rollback
  -- restores the counter, so numbers are unique and gap-free.
  select seq.next_number into v_next
    from public.number_sequences as seq where seq.doc_type = 'invoice' for update;
  update public.number_sequences as seq
     set next_number = v_next + 1
   where seq.doc_type = 'invoice';
  v_number := public.format_document_number('invoice'::public.document_type, v_next);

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

  -- Second pass with the locks held: allocate the invoice discount exactly,
  -- then write snapshots and (when issuing) the matching stock movements.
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
      (document_id, product_id, description, quantity, unit_price, discount, vat_rate, line_total)
    values
      (v_document_id, v_product_id,
       coalesce(nullif(btrim(coalesce(v_line ->> 'description', '')), ''),
                (select name from public.products where id = v_product_id)),
       v_quantity, v_price, v_line_discount, v_vat_rate, v_line_total);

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

-- -----------------------------------------------------------------------------
-- 5. Lifecycle: issue, void, credit note, payments, delivery
-- -----------------------------------------------------------------------------
create or replace function public.issue_invoice(p_id uuid)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_line record;
  v_available integer;
  v_allow_negative boolean;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.status <> 'draft' or v_document.type <> 'invoice' then
    raise exception 'Only draft invoices can be issued' using errcode = '23514';
  end if;
  select s.allow_negative_stock into v_allow_negative from public.settings as s where s.id limit 1;

  for v_line in
    select l.product_id, l.quantity
      from public.document_lines as l where l.document_id = p_id
     order by l.product_id
  loop
    if v_line.quantity <> floor(v_line.quantity) then
      raise exception 'Invalid invoice line quantity' using errcode = '22023';
    end if;
    select p.quantity into v_available from public.products as p
     where p.id = v_line.product_id for update;
    if v_available < v_line.quantity and not coalesce(v_allow_negative, false) then
      raise exception 'Insufficient stock' using errcode = '23514';
    end if;
    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (v_line.product_id, -v_line.quantity::integer, 'sale', v_document.number,
       'Invoice ' || v_document.number, auth.uid());
  end loop;

  update public.documents as d
     set status = 'issued', issue_date = current_date
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

create or replace function public.void_invoice(p_id uuid, p_reason text)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_line record;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' or v_document.status not in ('issued', 'paid', 'part_paid') then
    raise exception 'This invoice cannot be voided' using errcode = '23514';
  end if;

  -- Stock was deducted when the invoice was issued; put it back.
  for v_line in
    select l.product_id, l.quantity from public.document_lines as l
     where l.document_id = p_id order by l.product_id
  loop
    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (v_line.product_id, v_line.quantity::integer, 'return',
       'void:' || v_document.number, btrim(p_reason), auth.uid());
  end loop;

  update public.documents as d
     set status = 'void', notes = coalesce(d.notes, '') || E'\nVoided: ' || btrim(p_reason)
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

create or replace function public.create_credit_note(
  p_invoice_id uuid,
  p_lines jsonb,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.documents;
  v_item jsonb;
  v_line record;
  v_index integer;
  v_count integer;
  v_line_id uuid;
  v_quantity numeric;
  v_next bigint;
  v_number text;
  v_credit_id uuid;
  v_total numeric := 0;
  v_vat_total numeric := 0;
  v_line_vat numeric;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_lines), '') <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'At least one line is required' using errcode = '22023';
  end if;

  select d.* into v_invoice from public.documents as d where d.id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
  if v_invoice.type <> 'invoice' or v_invoice.status not in ('issued', 'paid', 'part_paid') then
    raise exception 'Credit notes require an issued invoice' using errcode = '23514';
  end if;

  select seq.next_number into v_next
    from public.number_sequences as seq where seq.doc_type = 'credit_note' for update;
  update public.number_sequences as seq
     set next_number = v_next + 1 where seq.doc_type = 'credit_note';
  v_number := public.format_document_number('credit_note'::public.document_type, v_next);

  insert into public.documents
    (type, number, status, customer_id, original_document_id, issue_date, currency,
     notes, terms, created_by)
  values
    ('credit_note', v_number, 'issued', v_invoice.customer_id, v_invoice.id,
     current_date, v_invoice.currency, btrim(p_reason), v_invoice.terms, auth.uid())
  returning id into v_credit_id;

  v_count := jsonb_array_length(p_lines);
  for v_index in 0 .. v_count - 1 loop
    v_item := p_lines -> v_index;
    v_line_id := nullif(btrim(coalesce(v_item ->> 'line_id', '')), '')::uuid;
    v_quantity := (v_item ->> 'quantity')::numeric;
    if v_line_id is null or v_quantity is null or v_quantity <= 0
       or v_quantity <> floor(v_quantity) then
      raise exception 'Invalid credit note line' using errcode = '22023';
    end if;
    select l.* into v_line from public.document_lines as l
     where l.id = v_line_id and l.document_id = p_invoice_id;
    if not found or v_quantity > v_line.quantity then
      raise exception 'Credit quantity exceeds the invoiced quantity' using errcode = '23514';
    end if;

    insert into public.document_lines
      (document_id, product_id, description, quantity, unit_price, discount, vat_rate, line_total)
    values
      (v_credit_id, v_line.product_id, 'Credit: ' || v_line.description, v_quantity,
       v_line.unit_price, 0, v_line.vat_rate,
       round(v_quantity * v_line.unit_price * (1 + v_line.vat_rate / 100), 2));

    insert into public.stock_movements
      (product_id, change, type, reference, note, user_id)
    values
      (v_line.product_id, v_quantity::integer, 'return', v_number,
       'Credit note ' || v_number, auth.uid());

    v_line_vat := round(v_quantity * v_line.unit_price * v_line.vat_rate / 100, 2);
    v_vat_total := v_vat_total + v_line_vat;
    v_total := v_total + v_quantity * v_line.unit_price + v_line_vat;
  end loop;

  update public.documents as d
     set subtotal = v_total - v_vat_total, discount = 0,
         vat_amount = v_vat_total, total = v_total
   where d.id = v_credit_id;

  return jsonb_build_object('id', v_credit_id, 'number', v_number);
end;
$$;

create or replace function public.record_payment(
  p_document_id uuid,
  p_amount numeric,
  p_method public.payment_method,
  p_reference text default null
)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_paid numeric;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment must be positive' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_document_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' or v_document.status not in ('issued', 'paid', 'part_paid') then
    raise exception 'Payments require an issued invoice' using errcode = '23514';
  end if;

  insert into public.payments (document_id, amount, method, reference, created_by)
  values (p_document_id, p_amount, p_method,
          nullif(btrim(coalesce(p_reference, '')), ''), auth.uid());

  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = p_document_id;

  update public.documents as d
     set status = case when v_paid >= d.total then 'paid' else 'part_paid' end
   where d.id = p_document_id
  returning d.* into v_document;
  return v_document;
end;
$$;

create or replace function public.update_delivery(
  p_document_id uuid,
  p_status public.delivery_status,
  p_delivered_at timestamptz default null,
  p_remarks text default null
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
          or public.has_role('sales'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_document_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' then
    raise exception 'Delivery is only tracked for invoices' using errcode = '23514';
  end if;

  update public.documents as d
     set delivery_status = p_status,
         delivered_at = case when p_status = 'delivered' then coalesce(p_delivered_at, now()) else null end,
         delivery_remarks = nullif(btrim(coalesce(p_remarks, '')), '')
   where d.id = p_document_id
  returning d.* into v_document;
  return v_document;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Read models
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
           d.delivery_status, d.customer_id,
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

create or replace function public.get_document(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'document', to_jsonb(d),
    'customer', to_jsonb(c),
    'lines', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at, l.id)
        from public.document_lines as l where l.document_id = d.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(to_jsonb(pay) order by pay.paid_at)
        from public.payments as pay where pay.document_id = d.id
    ), '[]'::jsonb)
  ) into v_result
  from public.documents as d
  join public.customers as c on c.id = d.customer_id
  where d.id = p_id;

  return v_result;
end;
$$;

create or replace function public.get_customers(p_search text default '')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'name', c.name, 'name_ar', c.name_ar,
           'vat_number', c.vat_number, 'phone', c.phone, 'email', c.email
         ) order by c.name), '[]'::jsonb)
  from public.customers as c
   where public.is_active_user()
     and (trim(coalesce(p_search, '')) = ''
          or c.name ilike '%' || trim(p_search) || '%'
          or coalesce(c.vat_number, '') ilike '%' || trim(p_search) || '%');
$$;

-- -----------------------------------------------------------------------------
-- 7. Grants and RLS
-- -----------------------------------------------------------------------------
revoke all on public.customers from anon, authenticated;
revoke all on public.documents from anon, authenticated;
revoke all on public.document_lines from anon, authenticated;
revoke all on public.payments from anon, authenticated;
revoke all on public.number_sequences from anon, authenticated;

grant select on public.customers to authenticated;
grant select on public.documents to authenticated;
grant select on public.document_lines to authenticated;
grant select on public.payments to authenticated;

alter table public.customers enable row level security;
alter table public.documents enable row level security;
alter table public.document_lines enable row level security;
alter table public.payments enable row level security;
alter table public.number_sequences enable row level security;

drop policy if exists "customers_select_active" on public.customers;
create policy "customers_select_active" on public.customers
  for select to authenticated using (public.is_active_user());
drop policy if exists "documents_select_active" on public.documents;
create policy "documents_select_active" on public.documents
  for select to authenticated using (public.is_active_user());
drop policy if exists "document_lines_select_active" on public.document_lines;
create policy "document_lines_select_active" on public.document_lines
  for select to authenticated using (public.is_active_user());
drop policy if exists "payments_select_active" on public.payments;
create policy "payments_select_active" on public.payments
  for select to authenticated using (public.is_active_user());

revoke all on function public.format_document_number(public.document_type, bigint) from public;
revoke all on function public.create_customer(text, text, text, text, text, text, text) from public;
revoke all on function public.update_customer(uuid, text, text, text, text, text, text, text) from public;
revoke all on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date) from public;
revoke all on function public.issue_invoice(uuid) from public;
revoke all on function public.void_invoice(uuid, text) from public;
revoke all on function public.create_credit_note(uuid, jsonb, text) from public;
revoke all on function public.record_payment(uuid, numeric, public.payment_method, text) from public;
revoke all on function public.update_delivery(uuid, public.delivery_status, timestamptz, text) from public;
revoke all on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) from public;
revoke all on function public.get_document(uuid) from public;
revoke all on function public.get_customers(text) from public;
revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean) from public;

grant execute on function public.format_document_number(public.document_type, bigint) to authenticated;
grant execute on function public.create_customer(text, text, text, text, text, text, text) to authenticated;
grant execute on function public.update_customer(uuid, text, text, text, text, text, text, text) to authenticated;
grant execute on function public.create_invoice(uuid, jsonb, numeric, text, text, boolean, date) to authenticated;
grant execute on function public.issue_invoice(uuid) to authenticated;
grant execute on function public.void_invoice(uuid, text) to authenticated;
grant execute on function public.create_credit_note(uuid, jsonb, text) to authenticated;
grant execute on function public.record_payment(uuid, numeric, public.payment_method, text) to authenticated;
grant execute on function public.update_delivery(uuid, public.delivery_status, timestamptz, text) to authenticated;
grant execute on function public.get_documents(public.document_type, public.document_status, uuid, text, date, date, numeric, numeric, integer, integer) to authenticated;
grant execute on function public.get_document(uuid) to authenticated;
grant execute on function public.get_customers(text) to authenticated;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean) to authenticated;

revoke all on function public.audit_document_changes() from public;

commit;

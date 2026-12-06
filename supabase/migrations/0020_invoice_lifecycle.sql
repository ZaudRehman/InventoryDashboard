-- =============================================================================
-- Invoice lifecycle: transactional job outbox, four status tracks, credit note
-- links, payment reversals, document files and ZATCA status groundwork.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Tables and columns.
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'delivery_status' and typnamespace = 'public'::regnamespace) then
    create type public.delivery_status as enum ('not_delivered', 'partly_delivered', 'delivered');
  else
    alter type public.delivery_status add value if not exists 'partly_delivered';
  end if;
end
$$;

alter table public.documents
  add column if not exists payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid', 'part_paid', 'paid', 'overpaid')),
  add column if not exists balance numeric(14, 2) not null default 0,
  add column if not exists zatca_status text not null default 'not_applicable'
    check (zatca_status in ('not_applicable', 'pending', 'cleared', 'reported', 'rejected', 'warning'));

alter table public.payments
  add column if not exists is_reversal boolean not null default false,
  add column if not exists reversal_of uuid,
  add column if not exists reason text;

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null check (job_type in ('render_pdf', 'send_email', 'zatca_submit')),
  document_id uuid references public.documents (id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed', 'dead')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  next_run_at timestamptz not null default now(),
  last_error text,
  locked_by text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists jobs_claim_idx
  on public.jobs (status, next_run_at, created_at)
  where status in ('queued', 'failed');

create table if not exists public.credit_note_links (
  id uuid primary key default gen_random_uuid(),
  credit_note_id uuid not null references public.documents (id) on delete cascade,
  invoice_line_id uuid not null references public.document_lines (id) on delete restrict,
  quantity numeric(14, 2) not null check (quantity > 0),
  return_to_stock boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.document_files (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  path text not null,
  kind text not null check (kind in ('pdf', 'po_scan', 'delivery_proof')),
  sha256 text not null,
  size_bytes bigint not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.zatca_submissions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  uuid uuid not null,
  invoice_hash text not null,
  previous_hash text,
  counter bigint not null,
  xml_path text not null,
  response jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'cleared', 'reported', 'rejected', 'warning')),
  created_at timestamptz not null default now()
);

alter table public.settings
  add column if not exists share_link_minutes integer not null default 1440
    check (share_link_minutes between 5 and 10080),
  add column if not exists allow_overpayment boolean not null default false,
  add column if not exists credit_note_limit numeric(14, 2);

-- Normalise legacy payment statuses into the legal status track.
update public.documents
   set status = 'issued',
       payment_status = case
         when status = 'paid' then 'paid'
         when status = 'part_paid' then 'part_paid'
         else payment_status
       end
 where status in ('paid', 'part_paid');

update public.documents as d
   set balance = greatest(d.total - coalesce((
     select sum(p.amount) from public.payments as p where p.document_id = d.id
   ), 0), 0)
 where d.type = 'invoice';

-- -----------------------------------------------------------------------------
-- 2. Job helpers. Jobs are written by database triggers inside the issue
--    transaction, so an invoice and its work exist together or not at all.
-- -----------------------------------------------------------------------------
create or replace function public.enqueue_job(
  p_job_type text,
  p_document_id uuid,
  p_payload jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select j.id into v_id
    from public.jobs as j
   where j.job_type = p_job_type
     and j.document_id = p_document_id
     and j.status in ('queued', 'running', 'failed')
   limit 1;
  if found then return v_id; end if;

  insert into public.jobs (job_type, document_id, payload)
  values (p_job_type, p_document_id, coalesce(p_payload, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.document_job_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.type in ('invoice', 'credit_note')
     and new.status in ('issued', 'void') then
    perform public.enqueue_job('render_pdf', new.id, jsonb_build_object('documentId', new.id));
  elsif tg_op = 'UPDATE' and new.type in ('invoice', 'credit_note')
        and new.status in ('issued', 'void')
        and old.status <> new.status then
    perform public.enqueue_job('render_pdf', new.id, jsonb_build_object('documentId', new.id));
  end if;
  return null;
end;
$$;

drop trigger if exists documents_enqueue_jobs on public.documents;
create trigger documents_enqueue_jobs
  after insert or update on public.documents
  for each row execute function public.document_job_trigger();

create or replace function public.claim_jobs(p_worker text, p_limit integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  with claimed as (
    select j.id
      from public.jobs as j
     where j.status in ('queued', 'failed')
       and j.next_run_at <= now()
     order by j.next_run_at, j.created_at
     for update skip locked
     limit greatest(coalesce(p_limit, 1), 1)
  )
  update public.jobs as j
     set status = 'running',
         locked_by = p_worker,
         locked_at = now(),
         attempts = j.attempts + 1,
         updated_at = now()
    from claimed
   where j.id = claimed.id
  returning jsonb_build_object(
    'id', j.id, 'job_type', j.job_type, 'document_id', j.document_id,
    'payload', j.payload, 'attempts', j.attempts
  ) into v_result;
  return coalesce(v_result, 'null'::jsonb);
end;
$$;

create or replace function public.complete_job(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.jobs
     set status = 'done', completed_at = now(), last_error = null,
         locked_by = null, locked_at = null, updated_at = now()
   where id = p_id;
end;
$$;

create or replace function public.fail_job(p_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.jobs;
  v_delay_minutes integer;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into v_job from public.jobs where id = p_id for update;
  if not found then return; end if;

  if v_job.attempts >= v_job.max_attempts then
    update public.jobs
       set status = 'dead', last_error = left(coalesce(p_error, 'Unknown error'), 2000),
           locked_by = null, locked_at = null, updated_at = now()
     where id = p_id;
  else
    v_delay_minutes := case v_job.attempts when 1 then 1 when 2 then 5 when 3 then 30 else 60 end;
    update public.jobs
       set status = 'failed',
           last_error = left(coalesce(p_error, 'Unknown error'), 2000),
           next_run_at = now() + (v_delay_minutes || ' minutes')::interval,
           locked_by = null, locked_at = null, updated_at = now()
     where id = p_id;
  end if;
end;
$$;

create or replace function public.requeue_stuck_jobs(p_minutes integer default 15)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.jobs
     set status = 'failed', next_run_at = now(), locked_by = null, locked_at = null,
         last_error = 'Requeued after worker timeout', updated_at = now()
   where status = 'running'
     and locked_at < now() - (greatest(coalesce(p_minutes, 15), 1) || ' minutes')::interval;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Payment status is derived from payment rows. Payments are never edited.
-- -----------------------------------------------------------------------------
create or replace function public.sync_payment_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document_id uuid := coalesce(new.document_id, old.document_id);
  v_paid numeric;
  v_total numeric;
begin
  if tg_op = 'DELETE' then return null; end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = v_document_id;
  select total into v_total from public.documents where id = v_document_id;
  if v_total is null then return null; end if;

  update public.documents as d
     set payment_status = case
           when v_paid <= 0 then 'unpaid'
           when v_paid >= d.total then 'paid'
           else 'part_paid'
         end,
         balance = greatest(d.total - v_paid, 0)
   where d.id = v_document_id;
  return null;
end;
$$;

drop trigger if exists payments_sync_status on public.payments;
create trigger payments_sync_status
  after insert on public.payments
  for each row execute function public.sync_payment_status();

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
  if v_document.type <> 'invoice' or v_document.status <> 'issued' then
    raise exception 'Payments require an issued invoice' using errcode = '23514';
  end if;

  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = p_document_id;
  if v_paid + p_amount > v_document.total
     and not (select allow_overpayment from public.settings where id) then
    raise exception 'Payment exceeds the outstanding balance' using errcode = '23514';
  end if;

  insert into public.payments (document_id, amount, method, reference, created_by)
  values (p_document_id, p_amount, p_method,
          nullif(btrim(coalesce(p_reference, '')), ''), auth.uid());

  select d.* into v_document from public.documents as d where d.id = p_document_id;
  return v_document;
end;
$$;

create or replace function public.reverse_payment(
  p_payment_id uuid,
  p_reason text
)
returns public.payments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.payments;
  v_reversal public.payments;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select * into v_source from public.payments where id = p_payment_id for update;
  if not found or v_source.is_reversal then
    raise exception 'Payment not found or already reversed' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.payments where reversal_of = p_payment_id) then
    raise exception 'Payment already reversed' using errcode = '23514';
  end if;

  insert into public.payments
    (document_id, amount, method, reference, created_by, is_reversal, reversal_of, reason)
  values
    (v_source.document_id, -v_source.amount, v_source.method,
     v_source.reference, auth.uid(), true, v_source.id, btrim(p_reason))
  returning * into v_reversal;
  return v_reversal;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Void and credit notes.
-- -----------------------------------------------------------------------------
create or replace function public.void_invoice(p_id uuid, p_reason text)
returns public.documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_line record;
  v_paid numeric;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type <> 'invoice' or v_document.status <> 'issued' then
    raise exception 'This invoice cannot be voided' using errcode = '23514';
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.payments where document_id = p_id;
  if v_paid <> 0 then
    raise exception 'Reverse all payments before voiding' using errcode = '23514';
  end if;
  if v_document.zatca_status in ('cleared', 'reported') then
    raise exception 'A submitted invoice cannot be voided; use a credit note' using errcode = '23514';
  end if;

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
     set status = 'void',
         payment_status = 'unpaid',
         balance = 0,
         notes = coalesce(d.notes, '') || E'\nVoided: ' || btrim(p_reason)
   where d.id = p_id
  returning d.* into v_document;
  return v_document;
end;
$$;

drop function if exists public.create_credit_note(uuid, jsonb, text);

create or replace function public.create_credit_note(
  p_invoice_id uuid,
  p_lines jsonb,
  p_reason text,
  p_number text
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
  v_return boolean;
  v_credited numeric;
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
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
  if v_number is null then
    raise exception 'Credit note number is required' using errcode = '22023';
  end if;
  if exists (select 1 from public.documents where type = 'credit_note' and number = v_number) then
    raise exception 'Credit note number already used' using errcode = '23505';
  end if;
  if coalesce(jsonb_typeof(p_lines), '') <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'At least one line is required' using errcode = '22023';
  end if;

  select d.* into v_invoice from public.documents as d where d.id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
  if v_invoice.type <> 'invoice' or v_invoice.status <> 'issued' then
    raise exception 'Credit notes require an issued invoice' using errcode = '23514';
  end if;

  insert into public.documents
    (type, number, status, customer_id, original_document_id, issue_date, currency,
     notes, terms, created_by, number_user_defined)
  values
    ('credit_note', v_number, 'issued', v_invoice.customer_id, v_invoice.id,
     current_date, v_invoice.currency, btrim(p_reason), v_invoice.terms, auth.uid(), true)
  returning id into v_credit_id;

  v_count := jsonb_array_length(p_lines);
  for v_index in 0 .. v_count - 1 loop
    v_item := p_lines -> v_index;
    v_line_id := nullif(btrim(coalesce(v_item ->> 'line_id', '')), '')::uuid;
    v_quantity := (v_item ->> 'quantity')::numeric;
    v_return := coalesce((v_item ->> 'return_to_stock')::boolean, false);
    if v_line_id is null or v_quantity is null or v_quantity <= 0
       or v_quantity <> floor(v_quantity) then
      raise exception 'Invalid credit note line' using errcode = '22023';
    end if;
    select l.* into v_line from public.document_lines as l
     where l.id = v_line_id and l.document_id = p_invoice_id;
    if not found then raise exception 'Invoice line not found' using errcode = 'P0002'; end if;

    select coalesce(sum(c.quantity), 0) into v_credited
      from public.credit_note_links as c where c.invoice_line_id = v_line_id;
    if v_quantity + v_credited > v_line.quantity then
      raise exception 'Credit quantity exceeds the remaining invoiced quantity' using errcode = '23514';
    end if;

    insert into public.credit_note_links
      (credit_note_id, invoice_line_id, quantity, return_to_stock)
    values (v_credit_id, v_line_id, v_quantity, v_return);

    insert into public.document_lines
      (document_id, product_id, description, quantity, unit_price, discount,
       vat_rate, line_total, vat_category, vat_reason)
    values
      (v_credit_id, v_line.product_id, 'Credit: ' || v_line.description, v_quantity,
       v_line.unit_price, 0, v_line.vat_rate,
       round(v_quantity * v_line.unit_price * (1 + v_line.vat_rate / 100), 2),
       v_line.vat_category, v_line.vat_reason);

    if v_return then
      insert into public.stock_movements
        (product_id, change, type, reference, note, user_id)
      values
        (v_line.product_id, v_quantity::integer, 'return', v_number,
         'Credit note ' || v_number, auth.uid());
    end if;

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

-- -----------------------------------------------------------------------------
-- 5. Grants.
-- -----------------------------------------------------------------------------
revoke all on public.jobs from anon, authenticated;
grant select on public.jobs to authenticated;
revoke all on public.credit_note_links from anon, authenticated;
grant select on public.credit_note_links to authenticated;
revoke all on public.document_files from anon, authenticated;
grant select on public.document_files to authenticated;
revoke all on public.zatca_submissions from anon, authenticated;
grant select on public.zatca_submissions to authenticated;

revoke all on function public.claim_jobs(text, integer) from public;
grant execute on function public.claim_jobs(text, integer) to service_role;
revoke all on function public.complete_job(uuid) from public;
grant execute on function public.complete_job(uuid) to service_role;
revoke all on function public.fail_job(uuid, text) from public;
grant execute on function public.fail_job(uuid, text) to service_role;
revoke all on function public.requeue_stuck_jobs(integer) from public;
grant execute on function public.requeue_stuck_jobs(integer) to service_role;
revoke all on function public.reverse_payment(uuid, text) from public;
grant execute on function public.reverse_payment(uuid, text) to authenticated;
revoke all on function public.create_credit_note(uuid, jsonb, text, text) from public;
grant execute on function public.create_credit_note(uuid, jsonb, text, text) to authenticated;

commit;

-- Invoice balance and payment status must include credit notes.
-- Refunds are negative reversal payments.

begin;

alter table public.documents
  add column if not exists credit_note_total numeric(14, 2) not null default 0,
  add column if not exists refund_due numeric(14, 2) not null default 0;

alter table public.documents drop constraint if exists documents_payment_status_check;
alter table public.documents
  add constraint documents_payment_status_check
  check (payment_status in ('unpaid', 'part_paid', 'paid', 'overpaid', 'credit_balance'));

alter table public.payments drop constraint if exists payments_amount_check;
alter table public.payments
  add constraint payments_amount_check
  check (amount > 0 or (amount < 0 and is_reversal));

create or replace function public.sync_invoice_balance(p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total numeric(14, 2);
  v_paid numeric(14, 2);
  v_credited numeric(14, 2);
  v_applied numeric(14, 2);
begin
  select d.total into v_total
    from public.documents as d
   where d.id = p_invoice_id and d.type = 'invoice';
  if v_total is null then return; end if;

  select coalesce(sum(p.amount), 0) into v_paid
    from public.payments as p
   where p.document_id = p_invoice_id;

  select coalesce(sum(l.line_total), 0) into v_credited
    from public.documents as d
    join public.document_lines as l on l.document_id = d.id
   where d.type = 'credit_note'
     and d.original_document_id = p_invoice_id
     and d.status <> 'void';

  v_applied := v_paid + v_credited;

  update public.documents as d
     set credit_note_total = v_credited,
         refund_due = greatest(v_applied - v_total, 0),
         balance = greatest(v_total - v_applied, 0),
         payment_status = case
           when v_applied <= 0 then 'unpaid'
           when v_paid > v_total then 'overpaid'
           when v_applied > v_total then 'credit_balance'
           when v_applied >= v_total then 'paid'
           else 'part_paid'
         end
   where d.id = p_invoice_id;
end;
$$;

create or replace function public.payments_sync_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document_id uuid := coalesce(new.document_id, old.document_id);
begin
  perform public.sync_invoice_balance(v_document_id);
  return null;
end;
$$;

drop trigger if exists payments_sync_status on public.payments;
create trigger payments_sync_status
  after insert or update or delete on public.payments
  for each row execute function public.payments_sync_status();

create or replace function public.credit_note_lines_sync_balance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document_id uuid := coalesce(new.document_id, old.document_id);
  v_invoice_id uuid;
begin
  select d.original_document_id into v_invoice_id
    from public.documents as d
   where d.id = v_document_id and d.type = 'credit_note';
  if v_invoice_id is not null then
    perform public.sync_invoice_balance(v_invoice_id);
  end if;
  return null;
end;
$$;

drop trigger if exists credit_note_lines_sync_balance on public.document_lines;
create trigger credit_note_lines_sync_balance
  after insert or update or delete on public.document_lines
  for each row execute function public.credit_note_lines_sync_balance();

create or replace function public.record_refund(
  p_invoice_id uuid,
  p_amount numeric,
  p_method public.payment_method,
  p_reference text default null
)
returns public.payments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_document public.documents;
  v_result public.payments;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Refund amount must be positive' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d
   where d.id = p_invoice_id and d.type = 'invoice' for update;
  if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
  if v_document.refund_due < p_amount then
    raise exception 'Refund exceeds the available credit' using errcode = '23514';
  end if;

  insert into public.payments
    (document_id, amount, method, reference, created_by, is_reversal, reason)
  values
    (p_invoice_id, -p_amount, p_method,
     nullif(btrim(coalesce(p_reference, '')), ''), auth.uid(), true,
     'Refund of customer credit')
  returning * into v_result;
  return v_result;
end;
$$;

do $$
declare
  v_row record;
begin
  for v_row in select id from public.documents where type = 'invoice' loop
    perform public.sync_invoice_balance(v_row.id);
  end loop;
end $$;

revoke all on function public.sync_invoice_balance(uuid) from public;
revoke all on function public.record_refund(uuid, numeric, public.payment_method, text) from public;
grant execute on function public.record_refund(uuid, numeric, public.payment_method, text) to authenticated;

commit;

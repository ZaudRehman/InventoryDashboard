-- Overpayment must be visible as its own payment status.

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
           when v_paid > d.total then 'overpaid'
           when v_paid >= d.total then 'paid'
           else 'part_paid'
         end,
         balance = greatest(d.total - v_paid, 0)
   where d.id = v_document_id;
  return null;
end;
$$;

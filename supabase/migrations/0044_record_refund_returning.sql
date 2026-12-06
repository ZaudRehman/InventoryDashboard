-- Fix record_refund returning clause.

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

revoke all on function public.record_refund(uuid, numeric, public.payment_method, text) from public;
grant execute on function public.record_refund(uuid, numeric, public.payment_method, text) to authenticated;

-- =============================================================================
-- Controlled flag for printing a COPY watermark on an existing document.
-- =============================================================================

begin;

create or replace function public.set_document_print_copy(p_id uuid, p_value boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.documents as d
     set print_copy = coalesce(p_value, false)
   where d.id = p_id and d.type in ('invoice', 'quotation', 'credit_note');
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
end;
$$;

revoke all on function public.set_document_print_copy(uuid, boolean) from public;
grant execute on function public.set_document_print_copy(uuid, boolean) to authenticated;

commit;

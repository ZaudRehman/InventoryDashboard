-- =============================================================================
-- Inline document number uniqueness check.
-- =============================================================================

begin;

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
    select 1
      from public.documents as d
     where d.type = p_type
       and d.number = v_number
       and (p_exclude_id is null or d.id <> p_exclude_id)
  );
end;
$$;

revoke all on function public.document_number_exists(public.document_type, text, uuid) from public;
grant execute on function public.document_number_exists(public.document_type, text, uuid) to authenticated;

commit;

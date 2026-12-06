-- Editable Arabic address for the Arabic header of printed documents.

begin;

alter table public.settings
  add column if not exists address_ar text;

create or replace function public.admin_update_company_arabic(
  p_address_ar text default null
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

  update public.settings as s
     set address_ar = nullif(btrim(coalesce(p_address_ar, '')), '')
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_update_company_arabic(text) from public;
grant execute on function public.admin_update_company_arabic(text) to authenticated;

commit;

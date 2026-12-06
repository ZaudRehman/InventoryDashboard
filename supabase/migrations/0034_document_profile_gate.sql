-- Block Send and Issue until the company profile is complete.

begin;

create or replace function public.documents_require_company_profile()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  s public.settings;
begin
  if not (
    (tg_op = 'INSERT' and new.type in ('invoice', 'credit_note') and new.status = 'issued')
    or (tg_op = 'INSERT' and new.type = 'quotation' and new.status = 'sent')
    or (tg_op = 'UPDATE' and new.status is distinct from old.status
        and ((new.type in ('invoice', 'credit_note') and new.status = 'issued')
             or (new.type = 'quotation' and new.status = 'sent')))
  ) then
    return new;
  end if;

  perform public.assert_company_profile_complete();

  select * into s from public.settings where id limit 1;
  if new.bank_box
     and nullif(btrim(coalesce(s.bank_account_name, '')), '') is null then
    raise exception 'Bank account name is required when the bank box is enabled' using errcode = '23514';
  end if;
  if new.bank_box
     and nullif(btrim(coalesce(s.bank_name, '')), '') is null then
    raise exception 'Bank name is required when the bank box is enabled' using errcode = '23514';
  end if;
  if new.bank_box
     and nullif(btrim(coalesce(s.iban, '')), '') is null then
    raise exception 'IBAN is required when the bank box is enabled' using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists documents_require_company_profile on public.documents;
create trigger documents_require_company_profile
  before insert or update of status, bank_box on public.documents
  for each row execute function public.documents_require_company_profile();

commit;

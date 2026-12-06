-- Arabic digits stay Latin until the owner decides otherwise.

begin;

alter table public.settings alter column arabic_header_digits set default false;
update public.settings set arabic_header_digits = false where id;

commit;

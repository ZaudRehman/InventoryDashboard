-- Printed delivery statement at the end of invoices and quotations.
-- Fix the settings audit trigger, which wrote a non-uuid literal into audit_log.

begin;

create or replace function public.settings_version_and_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb := to_jsonb(old) - 'updated_at' - 'profile_version';
  v_new jsonb := to_jsonb(new) - 'updated_at' - 'profile_version';
begin
  if v_old is distinct from v_new then
    new.profile_version := old.profile_version + 1;
    insert into public.audit_log
      (table_name, record_id, action, old_values, new_values, user_id)
    values
      ('settings', '00000000-0000-0000-0000-000000000001'::uuid, 'UPDATE', v_old, v_new, auth.uid());
  end if;
  return new;
end;
$$;

update public.settings
   set whatsapp_delivery_line = 'GOODS DELIVERED FROM DAMMAM INVENTORY'
 where id;

commit;

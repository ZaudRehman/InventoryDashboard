-- Remove the legacy admin_update_settings overload so named-argument calls
-- such as p_logo_path are not ambiguous.

begin;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text
);

commit;

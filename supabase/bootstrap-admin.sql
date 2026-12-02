-- =============================================================================
-- ONE-TIME BOOTSTRAP - create the first administrator
-- =============================================================================
-- Run this ONCE in the Supabase SQL editor (or with the service role key) after
-- the first person has signed up through the app. New sign-ups are deliberately
-- inactive ("pending approval"), so an admin must exist before anyone else can
-- be approved.
--
-- 1. Sign in to the app with the account that should become the admin.
-- 2. Replace the placeholder email below with that account's email.
-- 3. Run this script.
-- 4. Delete this file from the project once it has been used.
--
-- The change is recorded in public.audit_log with a null user_id (system change).
-- =============================================================================

do $$
declare
  v_email text := 'admin@example.com'; -- <-- CHANGE THIS
  v_user_id uuid;
begin
  select id into v_user_id
  from auth.users
  where lower(email) = lower(btrim(v_email));

  if v_user_id is null then
    raise exception 'No auth user found for %. Sign up in the app first.', v_email;
  end if;

  update public.profiles
     set role = 'admin'::public.user_role,
         is_active = true,
         disabled_at = null,
         updated_at = now()
   where id = v_user_id;

  if not found then
    raise exception 'No profile found for %. Check that migration 0001 was applied.', v_email;
  end if;
end
$$;

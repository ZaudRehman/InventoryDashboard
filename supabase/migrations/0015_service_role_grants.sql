-- =============================================================================
-- Service role needs base table privileges for trusted one-time tooling.
-- RLS is bypassed by service_role, but grants are still checked by Postgres.
-- =============================================================================

begin;

grant select, insert, update, delete on public.products to service_role;
grant select, insert, update, delete on public.product_images to service_role;
grant select on public.settings to service_role;

commit;

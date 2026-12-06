-- =============================================================================
-- Authenticated users need table privileges to read product photos. RLS policies
-- already allow active users to read and admin/warehouse to write.
-- =============================================================================

begin;

grant select, insert, update, delete on public.product_images to authenticated;

commit;

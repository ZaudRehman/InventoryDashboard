-- Service-side workers need to read documents for expiry and reminders.

begin;

grant select, update on public.documents to service_role;
grant select on public.document_lines to service_role;
grant select on public.customers to service_role;
grant select on public.salesmen to service_role;

notify pgrst, 'reload schema';

commit;

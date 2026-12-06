-- =============================================================================
-- Support flags and service-role grants for the invoice lifecycle UI and worker.
-- =============================================================================

begin;

alter table public.documents
  add column if not exists print_copy boolean not null default false;

grant select, insert, update, delete on public.jobs to service_role;
grant select, insert, update, delete on public.document_files to service_role;
grant select, insert on public.credit_note_links to service_role;
grant select, insert on public.zatca_submissions to service_role;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to service_role;
grant execute on function public.enqueue_job(text, uuid, jsonb) to service_role;
grant execute on function public.record_payment(uuid, numeric, public.payment_method, text) to service_role;
grant execute on function public.reverse_payment(uuid, text) to service_role;

commit;

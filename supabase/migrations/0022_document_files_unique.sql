-- =============================================================================
-- One stored file per kind per document so PDF workers are idempotent.
-- =============================================================================

begin;

create unique index if not exists document_files_document_kind
  on public.document_files (document_id, kind);

commit;

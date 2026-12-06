-- Add the timestamp assumed by document read models when ordering lines.
begin;

alter table public.document_lines
  add column if not exists created_at timestamptz not null default now();

commit;

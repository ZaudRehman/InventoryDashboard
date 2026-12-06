-- Add quotation lifecycle status values before functions reference them.

begin;

do $$
begin
  alter type public.document_status add value if not exists 'superseded';
  alter type public.document_status add value if not exists 'converted';
end
$$;

commit;

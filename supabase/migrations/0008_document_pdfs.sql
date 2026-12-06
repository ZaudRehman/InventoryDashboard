-- =============================================================================
-- Stored PDFs and signed share links for invoices and quotations.
-- Requires 0001-0007.
-- =============================================================================

begin;

alter table public.documents
  add column if not exists pdf_files jsonb not null default '{}'::jsonb;

create or replace function public.get_document_pdf_file(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_language text := lower(btrim(coalesce(p_language, 'en')));
  v_result jsonb;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_language not in ('en', 'ar') then
    raise exception 'Unsupported language' using errcode = '22023';
  end if;

  select d.pdf_files -> v_language into v_result
    from public.documents as d
   where d.id = p_id;

  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  return coalesce(v_result, 'null'::jsonb);
end;
$$;

create or replace function public.get_document_pdf_payload(
  p_id uuid,
  p_language text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_language text := lower(btrim(coalesce(p_language, 'en')));
  v_document public.documents;
  v_customer public.customers;
  v_settings public.settings;
  v_paid numeric;
  v_payment_count integer;
begin
  if not public.is_active_user()
     or not (
       public.has_role('admin'::public.user_role)
       or public.has_role('sales'::public.user_role)
     ) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_language not in ('en', 'ar') then
    raise exception 'Unsupported language' using errcode = '22023';
  end if;

  select * into v_document from public.documents as d where d.id = p_id;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type not in ('invoice', 'quotation') then
    raise exception 'Only invoices and quotations have PDFs' using errcode = '23514';
  end if;
  if v_document.status = 'void' then
    raise exception 'Void documents cannot be shared' using errcode = '23514';
  end if;

  select * into v_customer from public.customers as c where c.id = v_document.customer_id;
  select * into v_settings from public.settings as s where s.id limit 1;

  select coalesce(sum(amount), 0), count(*)
    into v_paid, v_payment_count
    from public.payments as pay where pay.document_id = p_id;

  return jsonb_build_object(
    'document', to_jsonb(v_document),
    'customer', to_jsonb(v_customer),
    'lines', (
      select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at, l.id), '[]'::jsonb)
        from public.document_lines as l where l.document_id = p_id
    ),
    'settings', jsonb_build_object(
      'company_name', v_settings.company_name,
      'company_name_ar', v_settings.company_name_ar,
      'address', v_settings.address,
      'vat_number', v_settings.vat_number,
      'commercial_registration', v_settings.commercial_registration,
      'logo_path', v_settings.logo_path,
      'bank_details', v_settings.bank_details,
      'terms', v_settings.terms,
      'currency', v_settings.currency,
      'zatca_enabled', v_settings.zatca_enabled
    ),
    'payments', jsonb_build_object('total', v_paid, 'count', v_payment_count),
    'language', v_language,
    'source', jsonb_build_object(
      'documentUpdatedAt', v_document.updated_at,
      'customerUpdatedAt', v_customer.updated_at,
      'settingsUpdatedAt', v_settings.updated_at,
      'lineCount', (select count(*) from public.document_lines as l where l.document_id = p_id),
      'paymentCount', v_payment_count,
      'paymentTotal', v_paid,
      'logoPath', v_settings.logo_path
    )
  );
end;
$$;

create or replace function public.mark_document_pdf(
  p_id uuid,
  p_language text,
  p_path text,
  p_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_language text := lower(btrim(coalesce(p_language, 'en')));
  v_document public.documents;
  v_files jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('sales'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_language not in ('en', 'ar') then
    raise exception 'Unsupported language' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_path, '')), '') is null or nullif(btrim(coalesce(p_hash, '')), '') is null then
    raise exception 'Path and hash are required' using errcode = '22023';
  end if;

  select d.* into v_document from public.documents as d where d.id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_document.type not in ('invoice', 'quotation') then
    raise exception 'Only invoices and quotations have PDFs' using errcode = '23514';
  end if;

  v_files := coalesce(v_document.pdf_files, '{}'::jsonb) || jsonb_build_object(
    v_language, jsonb_build_object(
      'path', btrim(p_path),
      'hash', btrim(p_hash),
      'generatedAt', now()
    )
  );

  update public.documents as d
     set pdf_files = v_files
   where d.id = p_id
  returning pdf_files into v_files;
  return v_files;
end;
$$;

-- Private bucket. Signed URLs are minted only by the Edge Function using the
-- service role; no client RLS policy is granted on this bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'document-pdfs',
  'document-pdfs',
  false,
  10485760,
  array['application/pdf']::text[]
)
on conflict (id) do update
   set public = excluded.public,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

revoke all on function public.get_document_pdf_file(uuid, text) from public;
revoke all on function public.get_document_pdf_payload(uuid, text) from public;
revoke all on function public.mark_document_pdf(uuid, text, text, text) from public;

grant execute on function public.get_document_pdf_file(uuid, text) to authenticated;
grant execute on function public.get_document_pdf_payload(uuid, text) to authenticated;
grant execute on function public.mark_document_pdf(uuid, text, text, text) to authenticated;

commit;

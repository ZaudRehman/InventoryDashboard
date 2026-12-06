-- =============================================================================
-- Product photo gallery: multiple images per product, thumbnails, ordering,
-- public storage bucket, and optional photos on quotation PDFs.
-- Requires 0001-0011.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Storage bucket. Public with unguessable random paths. Limit raised to 10 MB.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-photos',
  'product-photos',
  true,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
   set public = excluded.public,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "product_photos_read" on storage.objects;
create policy "product_photos_read"
  on storage.objects for select to authenticated
  using (bucket_id = 'product-photos' and public.is_active_user());

drop policy if exists "product_photos_write" on storage.objects;
create policy "product_photos_write"
  on storage.objects for all to authenticated
  using (
    bucket_id = 'product-photos'
    and split_part(name, '/', 1) = 'products'
    and (public.has_role('admin'::public.user_role)
         or public.has_role('warehouse'::public.user_role))
  )
  with check (
    bucket_id = 'product-photos'
    and split_part(name, '/', 1) = 'products'
    and (public.has_role('admin'::public.user_role)
         or public.has_role('warehouse'::public.user_role))
  );

-- -----------------------------------------------------------------------------
-- 2. Table: one row per photo, exactly one primary per product.
-- -----------------------------------------------------------------------------
create table if not exists public.product_images (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references public.products (id) on delete cascade,
  main_path   text not null,
  thumb_path  text not null,
  width       integer,
  height      integer,
  file_size   bigint,
  is_primary  boolean not null default false,
  sort_order  integer not null default 0,
  uploaded_by uuid references auth.users (id) on delete set null,
  uploaded_at timestamptz not null default now(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists product_images_product_idx
  on public.product_images (product_id, sort_order, created_at);

create unique index if not exists product_images_one_primary
  on public.product_images (product_id) where is_primary;

drop trigger if exists product_images_set_updated_at on public.product_images;
create trigger product_images_set_updated_at
  before update on public.product_images
  for each row execute function public.set_updated_at();

-- Migrate the legacy single photo_path into the new gallery.
insert into public.product_images
  (product_id, main_path, thumb_path, is_primary, sort_order, uploaded_at)
select p.id, p.photo_path, p.photo_path, true, 0, p.updated_at
  from public.products as p
 where p.photo_path is not null
   and btrim(p.photo_path) <> ''
   and not exists (
     select 1 from public.product_images as pi where pi.product_id = p.id
   );

create or replace function public.product_images_single_primary()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.is_primary then
    update public.product_images as pi
       set is_primary = false
     where pi.product_id = new.product_id
       and pi.id <> new.id
       and pi.is_primary;
  end if;
  return new;
end;
$$;

drop trigger if exists product_images_single_primary on public.product_images;
create trigger product_images_single_primary
  before insert or update of is_primary on public.product_images
  for each row execute function public.product_images_single_primary();

create or replace function public.product_images_promote_primary()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.is_primary then
    update public.product_images as pi
       set is_primary = true
     where pi.id = (
       select candidate.id
         from public.product_images as candidate
        where candidate.product_id = old.product_id
        order by candidate.sort_order, candidate.created_at, candidate.id
        limit 1
     );
  end if;
  return null;
end;
$$;

drop trigger if exists product_images_promote_primary on public.product_images;
create trigger product_images_promote_primary
  after delete on public.product_images
  for each row execute function public.product_images_promote_primary();

-- Keep the legacy products.photo_path column in sync for older read paths.
create or replace function public.product_images_sync_product()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_product_id uuid;
  v_path text;
begin
  if tg_op = 'DELETE' then
    v_product_id := old.product_id;
  else
    v_product_id := new.product_id;
  end if;

  select pi.main_path into v_path
    from public.product_images as pi
   where pi.product_id = v_product_id and pi.is_primary
   limit 1;

  update public.products as p
     set photo_path = v_path
   where p.id = v_product_id;
  return null;
end;
$$;

drop trigger if exists product_images_sync_product on public.product_images;
create trigger product_images_sync_product
  after insert or update or delete on public.product_images
  for each row execute function public.product_images_sync_product();

-- -----------------------------------------------------------------------------
-- 3. RLS. Everyone active can read. Only admin and warehouse can change photos.
-- -----------------------------------------------------------------------------
alter table public.product_images enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'product_images'
  ) then
    alter publication supabase_realtime add table public.product_images;
  end if;
end
$$;

drop policy if exists "product_images_read" on public.product_images;
create policy "product_images_read"
  on public.product_images for select to authenticated
  using (public.is_active_user());

drop policy if exists "product_images_write" on public.product_images;
create policy "product_images_write"
  on public.product_images for all to authenticated
  using (
    public.has_role('admin'::public.user_role)
    or public.has_role('warehouse'::public.user_role)
  )
  with check (
    public.has_role('admin'::public.user_role)
    or public.has_role('warehouse'::public.user_role)
  );

-- -----------------------------------------------------------------------------
-- 4. Write RPCs. Storage file removal is handled by the client after success.
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_primary_photo(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  update public.product_images as pi set is_primary = true where pi.id = p_id;
  if not found then raise exception 'Photo not found' using errcode = 'P0002'; end if;
end;
$$;

create or replace function public.admin_reorder_photos(
  p_product_id uuid,
  p_order uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select count(*) into v_count
    from public.product_images as pi
   where pi.product_id = p_product_id and pi.id = any(p_order);
  if v_count <> coalesce(array_length(p_order, 1), 0) then
    raise exception 'Photo order does not match this product' using errcode = '22023';
  end if;

  update public.product_images as pi
     set sort_order = item.ordinality - 1
    from unnest(p_order) with ordinality as item(id, ordinality)
   where pi.id = item.id;
end;
$$;

create or replace function public.admin_delete_photo(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_paths jsonb;
begin
  if not (public.has_role('admin'::public.user_role)
          or public.has_role('warehouse'::public.user_role)) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select jsonb_build_object('main', pi.main_path, 'thumb', pi.thumb_path)
    into v_paths
    from public.product_images as pi
   where pi.id = p_id;
  if v_paths is null then raise exception 'Photo not found' using errcode = 'P0002'; end if;

  delete from public.product_images as pi where pi.id = p_id;
  return v_paths;
end;
$$;

revoke all on function public.admin_set_primary_photo(uuid) from public;
grant execute on function public.admin_set_primary_photo(uuid) to authenticated;
revoke all on function public.admin_reorder_photos(uuid, uuid[]) from public;
grant execute on function public.admin_reorder_photos(uuid, uuid[]) to authenticated;
revoke all on function public.admin_delete_photo(uuid) from public;
grant execute on function public.admin_delete_photo(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. Quotation photo switch and PDF payload extension.
-- -----------------------------------------------------------------------------
alter table public.documents
  add column if not exists show_photos boolean not null default false;

create or replace function public.get_document_pdf_payload_v2(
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
  v_payload jsonb;
  v_document public.documents;
  v_settings public.settings;
  v_salesman public.salesmen;
  v_lines jsonb;
  v_photos jsonb;
begin
  v_payload := public.get_document_pdf_payload(p_id, p_language);
  select * into v_document from public.documents as d where d.id = p_id;
  select * into v_settings from public.settings as s where s.id limit 1;
  if v_document.salesman_id is not null then
    select * into v_salesman from public.salesmen as s where s.id = v_document.salesman_id;
  end if;

  select coalesce(jsonb_agg(
           to_jsonb(l) || jsonb_build_object(
             'image_path', (
               select pi.main_path
                 from public.product_images as pi
                where pi.product_id = l.product_id and pi.is_primary
                limit 1
             )
           )
           order by l.created_at, l.id
         ), '[]'::jsonb)
    into v_lines
    from public.document_lines as l
   where l.document_id = p_id;

  select coalesce(jsonb_agg(pi.main_path order by pi.sort_order, pi.created_at), '[]'::jsonb)
    into v_photos
    from public.product_images as pi
    join public.document_lines as l on l.product_id = pi.product_id
   where l.document_id = p_id;

  return v_payload || jsonb_build_object(
    'document', (v_payload -> 'document') || jsonb_build_object(
      'do_no', v_document.do_no,
      'lpo_no', v_document.lpo_no,
      'remarks', v_document.remarks,
      'zatca_qr', v_document.zatca_qr,
      'number_user_defined', v_document.number_user_defined,
      'show_photos', case when v_document.type = 'quotation' then v_document.show_photos else false end
    ),
    'lines', v_lines,
    'settings', (v_payload -> 'settings') || jsonb_build_object(
      'landline', v_settings.landline,
      'mobile', v_settings.mobile,
      'email', v_settings.email,
      'website', v_settings.website,
      'bank_account_name', v_settings.bank_account_name,
      'bank_name', v_settings.bank_name,
      'iban', v_settings.iban,
      'swift', v_settings.swift,
      'watermark_enabled', v_settings.watermark_enabled
    ),
    'salesman', case when v_salesman.id is null then 'null'::jsonb else to_jsonb(v_salesman) end,
    'source', (v_payload -> 'source') || jsonb_build_object(
      'showPhotos', case when v_document.type = 'quotation' then v_document.show_photos else false end,
      'photoPaths', v_photos
    )
  );
end;
$$;

revoke all on function public.get_document_pdf_payload_v2(uuid, text) from public;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to authenticated;

commit;

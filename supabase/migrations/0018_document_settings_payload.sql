-- =============================================================================
-- Settings writer and PDF payload extensions for document correctness, print
-- fidelity and WhatsApp output.
-- =============================================================================

begin;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean
);

create or replace function public.admin_update_settings(
  p_low_stock_threshold integer default null,
  p_vat_rate numeric default null,
  p_currency text default null,
  p_company_name text default null,
  p_company_name_ar text default null,
  p_address text default null,
  p_vat_number text default null,
  p_commercial_registration text default null,
  p_quotation_validity_days integer default null,
  p_terms text default null,
  p_allow_negative_stock boolean default null,
  p_zatca_enabled boolean default null,
  p_logo_path text default null,
  p_bank_details text default null,
  p_landline text default null,
  p_mobile text default null,
  p_email text default null,
  p_website text default null,
  p_bank_account_name text default null,
  p_bank_name text default null,
  p_iban text default null,
  p_swift text default null,
  p_watermark_enabled boolean default null,
  p_require_customer_vat_for_invoice boolean default null,
  p_brand_tagline text default null,
  p_watermark_text text default null,
  p_watermark_path text default null,
  p_whatsapp_payment_line text default null,
  p_whatsapp_delivery_line text default null,
  p_quantity_decimals integer default null,
  p_page_border boolean default null,
  p_table_min_height boolean default null,
  p_arabic_header_digits boolean default null,
  p_receiver_signature boolean default null,
  p_qr_size_mm numeric default null,
  p_zatca_mode text default null,
  p_zatca_invoice_type text default null,
  p_seller_building_number text default null,
  p_seller_street text default null,
  p_seller_district text default null,
  p_seller_city text default null,
  p_seller_postal_code text default null
)
returns public.settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.settings;
begin
  if not public.has_role('admin'::public.user_role) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_low_stock_threshold is not null and p_low_stock_threshold < 0 then
    raise exception 'Low-stock threshold cannot be negative' using errcode = '22023';
  end if;
  if p_vat_rate is not null and (p_vat_rate < 0 or p_vat_rate > 100) then
    raise exception 'VAT rate must be between 0 and 100' using errcode = '22023';
  end if;
  if p_quotation_validity_days is not null and p_quotation_validity_days <= 0 then
    raise exception 'Validity must be at least one day' using errcode = '22023';
  end if;
  if p_quantity_decimals is not null and p_quantity_decimals not between 0 and 3 then
    raise exception 'Quantity decimals must be between 0 and 3' using errcode = '22023';
  end if;
  if p_qr_size_mm is not null and p_qr_size_mm not between 20 and 40 then
    raise exception 'QR size must be between 20 and 40 mm' using errcode = '22023';
  end if;
  if p_zatca_mode is not null and p_zatca_mode not in ('off', 'optional', 'mandatory') then
    raise exception 'Invalid ZATCA mode' using errcode = '22023';
  end if;
  if p_zatca_invoice_type is not null and p_zatca_invoice_type not in ('standard', 'simplified') then
    raise exception 'Invalid ZATCA invoice type' using errcode = '22023';
  end if;

  update public.settings as s
     set low_stock_threshold = coalesce(p_low_stock_threshold, s.low_stock_threshold),
         vat_rate = coalesce(p_vat_rate, s.vat_rate),
         currency = coalesce(nullif(btrim(p_currency), ''), s.currency),
         company_name = coalesce(p_company_name, s.company_name),
         company_name_ar = coalesce(p_company_name_ar, s.company_name_ar),
         address = coalesce(p_address, s.address),
         vat_number = coalesce(p_vat_number, s.vat_number),
         commercial_registration = coalesce(p_commercial_registration, s.commercial_registration),
         quotation_validity_days = coalesce(p_quotation_validity_days, s.quotation_validity_days),
         terms = coalesce(p_terms, s.terms),
         allow_negative_stock = coalesce(p_allow_negative_stock, s.allow_negative_stock),
         zatca_enabled = coalesce(p_zatca_enabled, s.zatca_enabled),
         logo_path = case when p_logo_path = '' then null else coalesce(p_logo_path, s.logo_path) end,
         bank_details = coalesce(p_bank_details, s.bank_details),
         landline = coalesce(p_landline, s.landline),
         mobile = coalesce(p_mobile, s.mobile),
         email = coalesce(p_email, s.email),
         website = coalesce(p_website, s.website),
         bank_account_name = coalesce(p_bank_account_name, s.bank_account_name),
         bank_name = coalesce(p_bank_name, s.bank_name),
         iban = coalesce(p_iban, s.iban),
         swift = coalesce(p_swift, s.swift),
         watermark_enabled = coalesce(p_watermark_enabled, s.watermark_enabled),
         require_customer_vat_for_invoice = coalesce(
           p_require_customer_vat_for_invoice, s.require_customer_vat_for_invoice
         ),
         brand_tagline = coalesce(p_brand_tagline, s.brand_tagline),
         watermark_text = coalesce(p_watermark_text, s.watermark_text),
         watermark_path = case when p_watermark_path = '' then null else coalesce(p_watermark_path, s.watermark_path) end,
         whatsapp_payment_line = coalesce(p_whatsapp_payment_line, s.whatsapp_payment_line),
         whatsapp_delivery_line = coalesce(p_whatsapp_delivery_line, s.whatsapp_delivery_line),
         quantity_decimals = coalesce(p_quantity_decimals, s.quantity_decimals),
         page_border = coalesce(p_page_border, s.page_border),
         table_min_height = coalesce(p_table_min_height, s.table_min_height),
         arabic_header_digits = coalesce(p_arabic_header_digits, s.arabic_header_digits),
         receiver_signature = coalesce(p_receiver_signature, s.receiver_signature),
         qr_size_mm = coalesce(p_qr_size_mm, s.qr_size_mm),
         zatca_mode = coalesce(p_zatca_mode, s.zatca_mode),
         zatca_invoice_type = coalesce(p_zatca_invoice_type, s.zatca_invoice_type),
         seller_building_number = coalesce(p_seller_building_number, s.seller_building_number),
         seller_street = coalesce(p_seller_street, s.seller_street),
         seller_district = coalesce(p_seller_district, s.seller_district),
         seller_city = coalesce(p_seller_city, s.seller_city),
         seller_postal_code = coalesce(p_seller_postal_code, s.seller_postal_code)
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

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
  v_author jsonb;
  v_lines jsonb;
  v_photos jsonb;
begin
  v_payload := public.get_document_pdf_payload(p_id, p_language);
  select * into v_document from public.documents as d where d.id = p_id;
  select * into v_settings from public.settings as s where s.id limit 1;
  if v_document.salesman_id is not null then
    select * into v_salesman from public.salesmen as s where s.id = v_document.salesman_id;
  end if;

  select jsonb_build_object(
           'name', coalesce(p.full_name, p.email, 'Admin'),
           'email', p.email
         )
    into v_author
    from public.profiles as p
   where p.id = v_document.created_by;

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
      'show_photos', case when v_document.type = 'quotation' then v_document.show_photos else false end,
      'bank_box', v_document.bank_box,
      'receiver_signature', v_document.receiver_signature,
      'zatca_invoice_type', v_document.zatca_invoice_type,
      'buyer_building_number', v_document.buyer_building_number,
      'buyer_street', v_document.buyer_street,
      'buyer_district', v_document.buyer_district,
      'buyer_city', v_document.buyer_city,
      'buyer_postal_code', v_document.buyer_postal_code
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
      'watermark_enabled', v_settings.watermark_enabled,
      'brand_tagline', v_settings.brand_tagline,
      'watermark_text', v_settings.watermark_text,
      'watermark_path', v_settings.watermark_path,
      'whatsapp_payment_line', v_settings.whatsapp_payment_line,
      'whatsapp_delivery_line', v_settings.whatsapp_delivery_line,
      'quantity_decimals', v_settings.quantity_decimals,
      'page_border', v_settings.page_border,
      'table_min_height', v_settings.table_min_height,
      'arabic_header_digits', v_settings.arabic_header_digits,
      'receiver_signature', v_settings.receiver_signature,
      'qr_size_mm', v_settings.qr_size_mm,
      'zatca_mode', v_settings.zatca_mode,
      'zatca_invoice_type', v_settings.zatca_invoice_type,
      'seller_building_number', v_settings.seller_building_number,
      'seller_street', v_settings.seller_street,
      'seller_district', v_settings.seller_district,
      'seller_city', v_settings.seller_city,
      'seller_postal_code', v_settings.seller_postal_code
    ),
    'salesman', case when v_salesman.id is null then 'null'::jsonb else to_jsonb(v_salesman) end,
    'prepared_by', coalesce(v_author, '{"name":"Admin","email":null}'::jsonb),
    'source', (v_payload -> 'source') || jsonb_build_object(
      'showPhotos', case when v_document.type = 'quotation' then v_document.show_photos else false end,
      'photoPaths', v_photos,
      'settingsUpdatedAt', v_settings.updated_at,
      'bankBox', v_document.bank_box,
      'receiverSignature', v_document.receiver_signature,
      'quantityDecimals', v_settings.quantity_decimals
    )
  );
end;
$$;

revoke all on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text, text, text, text, text, text, text, text, text, boolean, boolean, text, text, text, text, text, integer, boolean, boolean, boolean, boolean, numeric, text, text, text, text, text, text, text) from public;
grant execute on function public.admin_update_settings(integer, numeric, text, text, text, text, text, text, integer, text, boolean, boolean, text, text, text, text, text, text, text, text, text, text, boolean, boolean, text, text, text, text, text, integer, boolean, boolean, boolean, boolean, numeric, text, text, text, text, text, text, text) to authenticated;
revoke all on function public.get_document_pdf_payload_v2(uuid, text) from public;
grant execute on function public.get_document_pdf_payload_v2(uuid, text) to authenticated;

commit;

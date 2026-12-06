-- The account form must write every field through the admin RPC.
-- Direct updates on settings are blocked by RLS.

begin;

drop function if exists public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean, text, text, text, text, text, integer, boolean,
  boolean, boolean, boolean, numeric, text, text, text, text, text, text, text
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
  p_seller_postal_code text default null,
  p_country text default null,
  p_tagline_ar text default null,
  p_signatory_name text default null,
  p_signatory_title text default null,
  p_stamp_path text default null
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
         seller_postal_code = coalesce(p_seller_postal_code, s.seller_postal_code),
         country = coalesce(nullif(btrim(p_country), ''), s.country),
         tagline_ar = coalesce(p_tagline_ar, s.tagline_ar),
         signatory_name = coalesce(p_signatory_name, s.signatory_name),
         signatory_title = coalesce(p_signatory_title, s.signatory_title),
         stamp_path = case when p_stamp_path = '' then null else coalesce(p_stamp_path, s.stamp_path) end
   where s.id
  returning s.* into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean, text, text, text, text, text, integer, boolean,
  boolean, boolean, boolean, numeric, text, text, text, text, text, text, text,
  text, text, text, text, text
) from public;
grant execute on function public.admin_update_settings(
  integer, numeric, text, text, text, text, text, text, integer, text,
  boolean, boolean, text, text, text, text, text, text, text, text, text,
  text, boolean, boolean, text, text, text, text, text, integer, boolean,
  boolean, boolean, boolean, numeric, text, text, text, text, text, text, text,
  text, text, text, text, text
) to authenticated;

commit;

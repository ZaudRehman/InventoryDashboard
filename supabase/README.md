# Supabase setup

## 1. Apply the migration

Run [`migrations/0001_auth_foundation.sql`](migrations/0001_auth_foundation.sql) in the
Supabase SQL editor, or with the CLI:

```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

Apply `0001_auth_foundation.sql`, then `0002_inventory.sql`, then
`0003_product_details.sql`, then `0004_invoicing.sql`, then
`0005_quotations.sql`, then `0006_analytics.sql`, `0007_product_grid.sql`,
`0008_document_pdfs.sql`, `0009_document_line_timestamps.sql`,
`0010_lychee_document_layout.sql`, `0011_product_codes.sql`.

The auth migration creates:

- `public.user_role`: `admin | sales | warehouse | viewer`
- `public.profiles`: one row per auth user, **inactive by default**
- `public.audit_log`: append-only record of every profile change
- triggers that create/sync profiles from `auth.users`
- `has_role()`, `is_active_user()`, `current_role()` helpers used by RLS
- `admin_update_profile()` and `update_my_profile()` RPCs

The inventory migration creates:

- `public.settings`: company defaults including the global low-stock threshold
- `public.products`: catalogue with a cached, trigger-maintained `quantity`
- `public.stock_movements`: append-only movement ledger; inserting a row is the
  only way quantity changes
- `get_inventory_dashboard()`, `get_inventory_brands()`, `import_products()` and
  `admin_update_settings()` RPCs
- RLS that lets active users read products/movements/settings but never write
  them directly

The product migration adds:

- `notes`, `wattage`, `colour_temperature`, `supplier` and `archived_at` columns
- `update_product()`, `record_stock_movement()`, `stocktake_product()`,
  `archive_product()`, `restore_product()` and two history RPCs
- a `product-photos` Storage bucket (5 MB, JPG/PNG/WebP) with role-based policies
- an admin exception to the product SELECT policy so archived rows can be restored

The invoicing migration adds:

- `customers`, `documents`, `document_lines`, `payments` and `number_sequences`
- `create_invoice()`, `issue_invoice()`, `void_invoice()`, `create_credit_note()`,
  `record_payment()`, `update_delivery()`, customer and read-model RPCs
- RLS that permits reads only; every write goes through a role-checking function
- document status/delivery/payment enums and a configurable number format in settings

The quotations migration adds:

- quotation creation, duplication, revision, status transitions and atomic
  convert-to-invoice functions
- `document_snapshots` for reproducible copies of what was sent
- `company-assets` Storage bucket for the company logo
- an extended settings RPC for company details, bank details, terms, logo and
  quotation validity

The analytics migration adds:

- `get_analytics()`: one aggregation of stock, movements, sales, customers,
  fast/slow movers and dead stock for the supplied filters
- `get_analytics_categories()`: distinct active categories for the filter UI

The PDF migrations add:

- `documents.pdf_files`, `get_document_pdf_payload()`, `mark_document_pdf()` and
  a private `document-pdfs` storage bucket
- `document_lines.created_at`, used to order lines in document reads

The product-grid migration adds:

- `products.custom_fields` and `settings.product_columns`
- validated RPCs to add/rename/delete/merge columns and to create, batch-create,
  edit custom values, and archive products
- no runtime DDL: custom columns are metadata plus JSONB values

## 2. Auth settings (Dashboard → Authentication)

| Setting | Value | Why |
| --- | --- | --- |
| **Confirm email** | On | FR-A4. Users must verify ownership of their address. |
| **Allow new users to sign up** | On | FR-A5 approval flow: anyone may *request* access, but their profile is inactive until an admin approves it. |
| **Site URL** | Your deployed origin (and `http://localhost:5173` locally) | Base for confirmation/recovery links. |
| **Redirect URLs** | `<origin>/auth/callback`, `<origin>/update-password` | Otherwise Supabase rejects the redirects. |
| **Rate limiting** | Enable and tighten the defaults for sign-in and sign-up | FR-A7. Supabase enforces this server-side; the UI backoff is only a courtesy. |
| **CAPTCHA** | Enable on sign-up and sign-in (Cloudflare Turnstile is free) | Stops automated credential attacks. |
| **SMTP** | Configure a real provider before go-live | Built-in email is rate-limited and unreliable in production. |
| **Email templates** | Keep Supabase's confirmation/recovery templates; they must include `{{ .ConfirmationURL }}` | PKCE links are handled by `/auth/callback`. |

**Never** put the service role key in the browser or in `VITE_*` variables. The app
uses only the publishable anon key; all privileged changes go through the RPCs
whose internal role checks are enforced by Postgres.

## 3. Create the first admin

1. Sign up in the app with the intended admin account.
2. Edit [`bootstrap-admin.sql`](bootstrap-admin.sql) and replace `admin@example.com`.
3. Run it once in the SQL editor, then delete the file.
4. Sign out and back in. The account is now active and can approve other users at `/users`.

## 4. Verify the security model

Run these checks in the SQL editor after setup. All of them must return `false`
(i.e. no rows leak) when executed as an unapproved or anonymous user:

```sql
-- A pending (inactive) user must not see other profiles.
select count(*) from public.profiles;      -- expect 1: only their own row

-- An anonymous caller must see nothing (anon has no SELECT grant).
-- Run with: select set_config('request.jwt.claim.role', 'anon', true);
select count(*) from public.profiles;      -- expect 0 / permission denied

-- Audit log is admin-only.
select count(*) from public.audit_log;     -- expect 0 for non-admins

-- A non-admin cannot call the admin RPC (must raise "Not authorized").
select public.admin_update_profile(
  (select id from public.profiles limit 1), 'admin', true, null
);
```

Also confirm the acceptance criteria from the PRD with direct API calls using the
anon key:

1. A user without a role cannot read or write any business table.
2. A viewer cannot create or edit anything.
3. An issued document is immutable (enforced when those tables are added; future
   migrations must use `public.is_active_user()` and `public.has_role()` in their
   policies).

## 5. Loading the original Dammam workbook

1. Sign in as an admin or warehouse user.
2. Open `/` → **Import products** and choose the `.xlsx` workbook.
3. Check the detected column mapping: `BRAND` → Brand, `PRODUCT` → Product name,
   the current quantity column → Quantity, and `UNIT PRICE` → Unit price.
   Unknown columns such as `AZEEZ` can stay unmapped.
4. Leave **Skip duplicates** selected and import. The database trims brand/name
   values, skips blank/TOTAL rows, matches on SKU or brand+name, and creates an
   `opening` movement for every product.
5. Verify the dashboard shows 509 products with no duplicates. Re-running the
   import with "Skip duplicates" changes nothing. Use "Update existing" only when
   you intend to overwrite prices and quantities with the file's values.

## 6. ZATCA before go-live

Fill in the company name (English and Arabic), address, VAT number and commercial
registration in `public.settings`. Turn `zatca_enabled` on only after the
accountant confirms e-invoicing is required and which phase applies. The print
view then embeds a TLV QR with seller name, VAT number, timestamp, total and VAT
amount. Later ZATCA phases may require submission to the authority, which is not
implemented here.

## 7. Deploy the PDF function

```bash
supabase link --project-ref <your-project-ref>
supabase functions deploy generate-document-pdf
```

`config.toml` keeps JWT verification on. The function verifies the caller's
session and role through `get_document_pdf_payload()` before rendering anything.
Supabase injects `SUPABASE_SERVICE_ROLE_KEY` into the function at runtime; it is
used only for storage upload and signed URLs and is never sent to the browser.

The embedded font files and their SIL Open Font Licence are in
`functions/generate-document-pdf/fonts/`. Do not remove them; without the font,
Arabic text renders incorrectly.

## 8. Where rate limiting actually happens

The UI delays repeated failed logins, but an attacker can bypass the UI. Real
protection is the server-side rate limit and CAPTCHA configured in step 2.
Do not remove those settings because the client "already handles it".

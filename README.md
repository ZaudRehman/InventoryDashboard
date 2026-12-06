# Inventory Dashboard

Stock, invoicing and quotation system for the Dammam warehouse. It replaces a
single Excel workbook with a multi-user web app: role-based access, an auditable
stock ledger, invoices/quotations, and analytics. The product requirements are in

## Stack

| Concern | Choice |
| --- | --- |
| Frontend | Vite, React 19, TypeScript (strict), Tailwind CSS 4 |
| Backend | Supabase Postgres, Auth, Storage, RLS, SQL functions |
| Data fetching | TanStack Query |
| Forms / validation | Zod + small local form components |
| Routing | React Router 7 |
| Charts | Chart.js via react-chartjs-2, lazy-loaded with `/analytics` |
| Tests | Vitest + Testing Library |
| Runtime deps | All open source, no CDN scripts |

## Local setup

Prerequisites: Node 22+, npm, and a Supabase project.

```bash
npm install
cp .env.example .env.local
# set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local
npm run dev
```

`http://localhost:5173` will open. The app shows a configuration screen until
both variables are real; it does not fail silently.

### Database

Apply migrations in order. They are additive and can be pasted into the Supabase
SQL editor as one file: [`supabase/all-migrations.sql`](supabase/all-migrations.sql).
The individual files are in [`supabase/migrations/`](supabase/migrations/):

1. `0001_auth_foundation.sql`: roles, profiles, RLS helpers, audit log
2. `0002_inventory.sql`: products, movements, settings, aggregation RPCs
3. `0003_product_details.sql`: extra product fields, photos, history
4. `0004_invoicing.sql`: customers, documents, lines, payments, numbering
5. `0005_quotations.sql`: quotations, revisions, snapshots, company assets
6. `0006_analytics.sql`: server-side analytics aggregation
7. `0007_product_grid.sql`: admin-defined columns and direct product management
8. `0008_document_pdfs.sql`: stored PDFs and a private storage bucket
9. `0009_document_line_timestamps.sql`: timestamp used to order document lines
10. `0010_lychee_document_layout.sql`: user-entered numbers, salesmen and LYCHEE fields
11. `0011_product_codes.sql`: barcode and unit on products and document lines

After migrating, configure Auth (confirm email, Site URL, redirect allowlist and
rate limits) per [`supabase/README.md`](supabase/README.md). Sign up once in the
app, then run [`supabase/bootstrap-admin.sql`](supabase/bootstrap-admin.sql) with
that email to create the first active admin. Sign-up is approval-based: a new
account has an inactive profile and sees no business data until an admin
activates it.

## Commands

```bash
npm run dev          # dev server
npm run build        # typecheck + production build
npm run preview      # serve dist/ locally
npm run typecheck    # types only
npm test             # single test run
npm run test:watch   # watch mode
```

## Architecture notes

**Postgres is the source of truth.** Clients never write business tables
directly: tables have RLS with select-only grants for active users, and every
mutation goes through a `SECURITY DEFINER` function that re-checks the caller's
role. UI permission checks are a convenience, not the security boundary. Helper
functions used in RLS use an empty `search_path` to avoid recursion and
search-path hijacking.

**Stock is a ledger, not a number.** `products.quantity` is a cached total
maintained only by inserting into immutable `stock_movements`. The trigger's
`UPDATE ... SET quantity = quantity + change` takes a row lock, so concurrent
adjustments cannot lose updates. Import writes an `opening` movement per
product; invoices write `sale` movements; voids and credit notes write `return`
movements. Quantity is never edited from the UI.

**One RPC per read model.** `get_inventory_dashboard()` and `get_analytics()`
return finished numbers plus the requested page of rows. Tiles, tables, charts
and CSV downloads therefore cannot disagree with each other or with the
database. This also keeps row-level data out of the browser for analytics.

**Numbering is transactional.** `create_invoice()` locks `number_sequences`,
increments it and writes the document, lines and stock movements in one
transaction. A failure rolls back the counter as well, so numbers stay unique
and gap-free. Products are locked in ID order to avoid deadlocks between
concurrent invoices. Quotations and credit notes have their own counters.

**Issued documents are immutable.** There are no client update/delete grants on
`documents` or `document_lines`. Corrections use credit notes; voiding is
admin-only, requires a reason, and returns stock. Line prices and descriptions
are snapshots, so later price changes never rewrite past documents.

**PDFs are generated on the server.** The `generate-document-pdf` Edge Function
renders the LYCHEE-style invoice and quotation layouts with pdfmake and an
embedded Noto Sans Arabic font, stores the exact file in the private
`document-pdfs` bucket, and returns a signed link valid for up to 7 days. A
source hash means an unchanged document reuses the stored file; any change
regenerates it. English and Arabic are separate stored files. The print HTML
routes remain as on-screen previews. ZATCA TLV tags 1–5 are encoded into a QR
only when enabled globally **and** opted into on that invoice.

**Localisation and theme.** All UI strings live in `src/lib/i18n.tsx` (English
and Arabic); document direction follows the language. Colours are semantic CSS
variables in `src/styles.css` with light/dark values, not scattered hex codes.

## Product data grid

`/products/manage` (admin only) is the direct-editing counterpart to file import:

- Add, rename and delete custom columns. Column keys are validated against a
  reserved-name list; values are stored in `products.custom_fields` and column
  metadata in `settings.product_columns`. No runtime DDL is issued.
- Merge two or more columns into a target column with a configurable separator,
  optionally removing the source columns. The merge runs server-side across all
  active products.
- Add one product with an optional opening quantity, or paste a batch of
  tab-separated rows copied from a spreadsheet (no file upload).
- Edit custom cells inline, select multiple products and archive them in one
  operation. Archiving preserves stock movements and document history.

Warehouse users may create products and edit custom cells; only admins change
column definitions or archive products. All operations are database functions
with role checks and audit logging.

## Project layout

```text
src/
  components/        UI primitives, auth layout, guards, app shell, dialogs
  hooks/             AuthProvider, debounce
  lib/               supabase client, env, i18n, theme, permissions,
                     validation, inventory/product/invoice/quotation helpers
  pages/             auth, dashboard, products, invoices, quotations, analytics
  types/database.ts  hand-written mirror of the SQL schema
supabase/
  migrations/        0001–0009, plus all-migrations.sql
  functions/generate-document-pdf/
                     server-side PDF renderer, fonts and font licence
  bootstrap-admin.sql
  config.toml        Edge Function auth configuration
  README.md          Supabase configuration and verification steps
tests/               unit and component tests
```

`src/types/database.ts` is maintained by hand. When changing a migration, update
the matching table/function type in the same commit; the strict TypeScript
settings will catch most mismatches at build time.

## Testing

`npm test` covers permission matrices, redirect sanitisation, validation keys,
CSV parsing, discount allocation, ZATCA TLV encoding, status transitions and
component integration for the main pages. SQL logic is exercised against the
live project during setup rather than by a local Postgres test fixture. A
staging project is preferable to mocks for that layer.

## Deployment

Any static host with SPA fallback works (Cloudflare Pages, Netlify, GitHub
Pages). Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as build variables,
set the Supabase Site URL and redirect allowlist to the deployed origin, and
serve over HTTPS. `public/_headers` contains CSP/HSTS/frame options for Netlify
and Cloudflare Pages.

## Operational readiness

| Gap | Mitigation | Remaining action |
| --- | --- | --- |
| ZATCA | TLV tags 1–5 in the print QR, gated by `zatca_enabled`; checklist in [`docs/ZATCA-CHECKLIST.md`](docs/ZATCA-CHECKLIST.md) | Accountant must confirm phase and whether submission is required before live invoices |
| Backups | Weekly `pg_dump` workflow with 30-day retention (`.github/workflows/backup.yml`); restore procedure in [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | Add secrets, run a restore test, and create the staging project |
| CI | `.github/workflows/ci.yml` runs typecheck, tests and build on push and PR | Enable Actions on the repository |
| Source data | Workbook columns documented in [`docs/SOURCE-DATA-MAPPING.md`](docs/SOURCE-DATA-MAPPING.md); Import dialog has a `PLATO STOCK workbook` preset that maps brand, name, unit price and current quantity correctly | Decide whether to import OUT/sample history; AZEEZ meaning is still undocumented |
| Free-tier pause | `.github/workflows/keep-alive.yml` pings the REST endpoint every 12 hours | Add the URL/key secrets |

Secrets and staging setup are described in [`docs/OPERATIONS.md`](docs/OPERATIONS.md).
Do not point staging at the production database.

## Product photos

Product photos are stored in the public `product-photos` Supabase Storage bucket
with random file names. The `product_images` table holds one row per photo with
a main image, a thumbnail, primary flag, sort order and uploader. Admin and
Warehouse can upload, reorder, set primary and delete. Sales and Viewer can read
only. Both layers are enforced by RLS and storage policies.

Migrations `0012_product_photos.sql`, `0013_dashboard_photo_fields.sql` and
`0014_quotation_photo_switch.sql` add the table, bucket policies, dashboard
fields and the per-quotation photo switch. They are included in
`supabase/all-migrations.sql`. After applying them, deploy the updated
`generate-document-pdf` Edge Function before generating quotation PDFs with
photos.

The browser resizes each upload to a 1000 px main image and a 200 px thumbnail,
both WebP where supported, with EXIF rotation corrected. Files over 10 MB or
not in JPEG, PNG or WebP are rejected inline. The product page gallery supports
file picker, drag and drop, clipboard paste, a mobile camera button,
full-screen viewing, ordering, primary selection and confirmed deletion.

The dashboard offers a Table and Grid view, a thumbnail column, a Missing
photos tile and a No photo filter. The invoice and quotation item picker shows
a thumbnail, price and available stock, and can search by barcode.

One-time import of the 342 photos embedded in the PLATO workbook is a local
script, not part of the web app. It uses a service role key that must stay on
your machine:

```bash
SUPABASE_URL=https://your-project.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key \
npm run photos:import
```

The command defaults to a dry run and writes
`docs/product-photo-import-report.md` for review. Add `--apply` only after the
report is approved. The report lists corrupted images, rows with several
pictures, unmatched pictures, rejected files and products still without a
photo.

## Product code decision, 5 December 2026

Barcode and item code have been removed from the product form, product list, item search, invoice and quotation PDFs, and the application database functions that copied them. The columns are kept for now and are unused. Do not add barcodes back from the LYCHEE samples. If item codes are needed later, add a separate optional field and design its workflow first.

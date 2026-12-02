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

1. `0001_auth_foundation.sql` — roles, profiles, RLS helpers, audit log
2. `0002_inventory.sql` — products, movements, settings, aggregation RPCs
3. `0003_product_details.sql` — extra product fields, photos, history
4. `0004_invoicing.sql` — customers, documents, lines, payments, numbering
5. `0005_quotations.sql` — quotations, revisions, snapshots, company assets
6. `0006_analytics.sql` — server-side analytics aggregation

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

**PDF is print-ready HTML.** `/invoices/:id/print` and `/quotations/:id/print`
render A4 layouts that the browser prints to PDF. This was chosen over jsPDF
because standard PDF fonts cannot render Arabic; the print path handles RTL and
mixed-language text correctly. ZATCA TLV tags 1–5 are encoded into a QR when
`zatca_enabled` is set in settings.

**Localisation and theme.** All UI strings live in `src/lib/i18n.tsx` (English
and Arabic); document direction follows the language. Colours are semantic CSS
variables in `src/styles.css` with light/dark values, not scattered hex codes.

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
  migrations/        0001–0006, plus all-migrations.sql
  bootstrap-admin.sql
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
live project during setup rather than by a local Postgres test fixture — a
staging project is preferable to mocks for that layer.

## Deployment

Any static host with SPA fallback works (Cloudflare Pages, Netlify, GitHub
Pages). Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as build variables,
set the Supabase Site URL and redirect allowlist to the deployed origin, and
serve over HTTPS. `public/_headers` contains CSP/HSTS/frame options for Netlify
and Cloudflare Pages.

## Known gaps

These are deliberate, not oversights:

- **ZATCA**: QR fields are implemented, but applicability, phase and any
  submission requirement must be confirmed with the company accountant before
  live use.
- **Backups and staging**: the free Supabase tier has no guaranteed automatic
  backups. A scheduled export, a restore test and a separate staging project
  are still outstanding.
- **CI**: no GitHub Actions pipeline yet. `npm run build` and `npm test` are the
  current gates.
- **Source data**: the `AZEEZ` column, unlabelled quantity columns, the 15 OUT
  columns and the UN-DELIVERED sheet are not imported. Their meaning is still an
  open question in the PRD.
- **Free-tier pause**: Supabase may pause an inactive project; a keep-alive job
  has not been added.

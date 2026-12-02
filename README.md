# Inventory Dashboard

Web-based inventory dashboard, invoicing and quotations for the Dammam warehouse.
This repository currently contains the **complete Auth module**, the **complete
Inventory Dashboard module** (FR-D1–D9), the **complete Product info module**
(FR-P1–P9), the **complete Invoice generator** (FR-I1–I12), the **complete
Quotation maker** (FR-Q1–Q10) and the **complete Analytics page** (FR-N1–N9).
All six modules in the PRD are now implemented. The source requirements are in
[`docs/Product Requirements Document Inventory Dashboard.md`](docs/Product%20Requirements%20Document%20Inventory%20Dashboard.md).

## Stack

- Vite + React 19 + TypeScript (strict) + Tailwind CSS 4
- Supabase: Postgres, Auth, RLS, database functions, Storage (later)
- TanStack Query for server state, Zod for validation, React Router 7
- Vitest + Testing Library for tests
- All libraries open source; no CDN scripts, no runtime licence cost

## Quick start

```bash
npm install
cp .env.example .env.local   # then add your Supabase URL and anon/publishable key
npm run dev
```

Open `http://localhost:5173`.

1. Apply the migrations in order in the Supabase SQL editor (or with `supabase db push`):
   [`0001_auth_foundation.sql`](supabase/migrations/0001_auth_foundation.sql),
   [`0002_inventory.sql`](supabase/migrations/0002_inventory.sql), then
   [`0003_product_details.sql`](supabase/migrations/0003_product_details.sql), then
   [`0004_invoicing.sql`](supabase/migrations/0004_invoicing.sql), then
   [`0005_quotations.sql`](supabase/migrations/0005_quotations.sql), then
   [`0006_analytics.sql`](supabase/migrations/0006_analytics.sql).
2. Configure Auth settings, redirect URLs and rate limits as described in
   [`supabase/README.md`](supabase/README.md).
3. Sign up once in the app, then run [`supabase/bootstrap-admin.sql`](supabase/bootstrap-admin.sql)
   with that email to create the first administrator.

**Never put the service role key in `.env.local` or any `VITE_*` variable.**

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Type-check and production build |
| `npm run preview` | Serve the production build locally |
| `npm run typecheck` | TypeScript check only |
| `npm test` | Run the test suite once |
| `npm run test:watch` | Watch mode |

## Auth behaviour

- Email + password sign-up with confirmation email (PKCE flow).
- New accounts are created **inactive** by a database trigger. They can sign in
  but see nothing until an administrator approves them.
- Roles: `admin`, `sales`, `warehouse`, `viewer`. They are stored in
  `public.profiles` and checked by RLS policies; UI guards are a convenience,
  not the security boundary.
- Account states: **pending** (inactive, no `disabled_at`), **active**, and
  **disabled** (inactive with `disabled_at` set).
- Password reset by email link; `/auth/callback` exchanges one-time codes and
  routes to the right screen; the code is removed from browser history.
- Admin screen at `/users`: approve, change role, disable/enable, and view the
  account audit trail.
- An admin cannot change their own role/status or remove the last active admin;
  both rules are enforced inside `admin_update_profile()`.
- English and Arabic UI with RTL layout, light/dark themes, keyboard-accessible
  forms, labelled inputs and visible focus states.
- Failed logins return the same generic message; repeated attempts are delayed
  in the UI and rate-limited server-side by Supabase Auth.

### Security model

- Browser uses only the anon key. All privileged writes go through
  `admin_update_profile()` and `update_my_profile()`, which re-check the caller
  inside Postgres.
- `profiles` and `audit_log` have RLS; clients can only select their own profile
  (admins can select all).
- Helper functions used by policies are `SECURITY DEFINER` with an empty
  `search_path` to avoid recursion and search-path hijacking.
- Every profile change is written to an append-only `audit_log`.
- Security headers (CSP, HSTS, frame options, referrer policy) are in
  `public/_headers` for Netlify / Cloudflare Pages.
- Redirects after login are restricted to same-origin relative paths.

## Inventory Dashboard

- All totals, filtering, sorting and pagination happen in Postgres through
  `get_inventory_dashboard()`. A request returns one JSON object containing
  catalogue-wide totals, filtered totals and the requested page, so the tiles
  and the table can never disagree.
- Stock quantity is a cached total updated only by an immutable
  `stock_movements` row; the row lock in the trigger makes simultaneous
  adjustments safe. Import writes an `opening` movement for each new product.
- Search is debounced and server-side, so 5,000+ products stay fast.
- Low stock uses `products.reorder_level` when set, otherwise the global
  threshold in `settings` (admin-editable on the dashboard).
- Import accepts CSV and XLSX: choose the file, map columns (common Excel
  headers are detected automatically), review rows and errors, then choose to
  skip or update duplicates. The database re-validates every row.
- Export writes the current filtered view (all matching rows, not just the
  visible page) to a UTF-8 CSV with a BOM for Arabic in Excel.

## Product info

- `/products` lists the catalogue; each name links to `/products/:id`.
- All product fields (SKU, Arabic name, category, wattage, colour temperature,
  supplier, notes, prices, reorder level, carton size, photo) are editable by
  admins and warehouse users. Sales and viewers are read-only.
- Quantity is never editable: IN / OUT / adjustment forms call
  `record_stock_movement()`, which locks the product row, checks stock, and
  inserts a movement. The negative-stock rule can only be overridden by an
  admin, per movement or through the `allow_negative_stock` setting.
- Stock count mode records the difference from the physical count as an
  adjustment movement.
- Full movement history (reason, reference, note, user, date) is filterable and
  paginated; price changes are shown separately from the audit log.
- Archiving keeps the row and its history; admins can restore it from the
  archived list on `/products`.
- Photos go to a 5 MB Supabase Storage bucket with upload restricted to admin
  and warehouse roles.

## Invoice generator

- `create_invoice()` is one transaction: it locks the number sequence, assigns a
  gap-free number, writes the document and price/description snapshots, and
  inserts the stock movements. Any failure rolls everything back. Products are
  locked in ID order so 50 parallel creators cannot deadlock or collide.
- Invoices can be created as issued (stock deducted) or draft; `issue_invoice()`
  deducts stock later for drafts. Issued invoices cannot be edited or deleted —
  there are no client write grants on documents or lines.
- Voiding is admin-only, requires a reason and returns stock. Credit notes return
  selected quantities against an issued invoice with their own number sequence.
- Payments (cash, bank transfer, card, cheque) are append-only records that move
  the status to part-paid/paid. Delivery status replaces the UN-DELIVERED sheet.
- Print-ready HTML at `/invoices/:id/print` gives reliable Arabic/RTL output via
  the browser's Save as PDF. Company details, terms, bank details and a QR are
  included; ZATCA TLV tags 1–5 are generated when `zatca_enabled` is on.
- **ZATCA remains a gating item**: confirm applicability, phase, seller details
  and submission requirements with the company accountant before go-live.

## Quotation maker

- Quotations use their own gap-free `QT-0000` sequence, the same customers,
  lines, discounts and VAT rules, and never touch stock. Line editors show
  current availability.
- Statuses Draft → Sent → Accepted/Rejected/Expired are validated server-side;
  invalid transitions are rejected. Validity is configurable and printed.
- Duplicate creates a clean copy; Revise creates a new version with a parent
  link. Convert to invoice reuses the atomic invoice function to create a
  **draft** invoice (no stock change) and marks the quotation accepted.
- The print view at `/quotations/:id/print` is print-ready HTML with company
  logo, VAT number, bank details, terms, a signature area, page numbers and
  correct Arabic/RTL for mixed-language names.
- Saving a version stores a structured snapshot in `document_snapshots`; the
  saved view at `?snapshot=1` reproduces exactly what was sent, regardless of
  later edits. Secure links, email and WhatsApp sharing are available on the
  detail page.
- Company details, logo and document defaults are editable at `/account` by
  admins.

## Analytics

- `get_analytics()` returns every figure for the current filters in one
  Postgres call, so charts, tables and CSV always agree with the dashboard and
  with each other. No row-level data is downloaded to the browser.
- Four stock charts (pieces/value by brand, top products by value, stock
  health) plus movement-per-day/month, sales value per month, invoices per
  month, fast/slow movers, top customers and dead stock with tied-up value.
- Date range, brand, category, movement granularity and dead-stock age apply to
  every figure. Each chart has a data-table toggle and its own CSV download.
- Charts are legible in light/dark themes and on phones; the stock-health chart
  repeats its counts as text so it never relies on colour alone. Chart.js is
  lazy-loaded with the Analytics route, keeping the login/dashboard bundle small.

## Project layout

```text
src/
  components/    UI primitives, auth layout, route guards, app shell
  hooks/         AuthProvider / useAuth
  lib/           Supabase client, env, i18n, theme, permissions, validation
  pages/         Login, Sign-up, Reset, Callback, Update password,
                 Pending approval, Home, Users
  types/         Database types (mirror the SQL migration)
supabase/
  migrations/    0001 auth, 0002 inventory, 0003 product details
  bootstrap-admin.sql
  README.md      Supabase configuration steps
tests/           Unit and component tests
```

## Deployment

Any free static host works (Cloudflare Pages, Netlify, GitHub Pages). Add the
`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` build variables, set the
Supabase Site URL and redirect allowlist to the deployed origin, and enable
HTTPS. See [`supabase/README.md`](supabase/README.md) for the full checklist.

import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router-dom'
import { AppShell } from './components/layout/AppShell'
import {
  PublicOnly,
  RequireAuth,
  RequireRole,
  RequireSession,
} from './components/routing/Guards'
import {
  ConfigurationError,
  FullPageLoader,
  SimpleStatePage,
} from './components/routing/StatePages'
import { env } from './lib/env'

const AnalyticsPage = lazy(() =>
  import('./pages/AnalyticsPage').then((module) => ({ default: module.AnalyticsPage })),
)
import { AuthCallbackPage } from './pages/AuthCallbackPage'
import { DashboardPage } from './pages/DashboardPage'
import { FailedJobsPage } from './pages/FailedJobsPage'
import { HomePage } from './pages/HomePage'
import { InvoiceDetailPage } from './pages/InvoiceDetailPage'
import { InvoiceEditorPage } from './pages/InvoiceEditorPage'
import { InvoicePrintPage } from './pages/InvoicePrintPage'
import { InvoicesPage } from './pages/InvoicesPage'
import { LoginPage } from './pages/LoginPage'
import { PendingApprovalPage } from './pages/PendingApprovalPage'
import { ProductDetailPage } from './pages/ProductDetailPage'
import { ProductManagerPage } from './pages/ProductManagerPage'
import { ProductsPage } from './pages/ProductsPage'
import { QuotationDetailPage } from './pages/QuotationDetailPage'
import { QuotationEditorPage } from './pages/QuotationEditorPage'
import { QuotationPrintPage } from './pages/QuotationPrintPage'
import { QuotationsPage } from './pages/QuotationsPage'
import { ResetPasswordPage } from './pages/ResetPasswordPage'
import { SignUpPage } from './pages/SignUpPage'
import { UpdatePasswordPage } from './pages/UpdatePasswordPage'
import { UsersPage } from './pages/UsersPage'

export default function App() {
  if (!env.configured) return <ConfigurationError />

  return (
    <Routes>
      <Route
        path="/login"
        element={
          <PublicOnly>
            <LoginPage />
          </PublicOnly>
        }
      />
      <Route
        path="/signup"
        element={
          <PublicOnly>
            <SignUpPage />
          </PublicOnly>
        }
      />
      <Route
        path="/reset-password"
        element={
          <PublicOnly>
            <ResetPasswordPage />
          </PublicOnly>
        }
      />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />

      <Route
        path="/update-password"
        element={
          <RequireSession>
            <UpdatePasswordPage />
          </RequireSession>
        }
      />
      <Route
        path="/pending-approval"
        element={
          <RequireSession>
            <PendingApprovalPage />
          </RequireSession>
        }
      />
      <Route
        path="/invoices/:id/print"
        element={
          <RequireSession>
            <InvoicePrintPage />
          </RequireSession>
        }
      />
      <Route
        path="/quotations/:id/print"
        element={
          <RequireSession>
            <QuotationPrintPage />
          </RequireSession>
        }
      />

      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route path="/" element={<DashboardPage />} />
        <Route path="/account" element={<HomePage />} />
        <Route
          path="/analytics"
          element={
            <Suspense fallback={<FullPageLoader />}>
              <AnalyticsPage />
            </Suspense>
          }
        />
        <Route path="/products" element={<ProductsPage />} />
        <Route
          path="/products/manage"
          element={
            <RequireRole roles={['admin']}>
              <ProductManagerPage />
            </RequireRole>
          }
        />
        <Route path="/products/:id" element={<ProductDetailPage />} />
        <Route path="/invoices" element={<InvoicesPage />} />
        <Route
          path="/invoices/new"
          element={
            <RequireRole roles={['admin', 'sales']}>
              <InvoiceEditorPage />
            </RequireRole>
          }
        />
        <Route path="/invoices/:id" element={<InvoiceDetailPage />} />
        <Route
          path="/jobs"
          element={
            <RequireRole roles={['admin']}>
              <FailedJobsPage />
            </RequireRole>
          }
        />
        <Route path="/quotations" element={<QuotationsPage />} />
        <Route
          path="/quotations/new"
          element={
            <RequireRole roles={['admin', 'sales']}>
              <QuotationEditorPage />
            </RequireRole>
          }
        />
        <Route
          path="/quotations/:id/revise"
          element={
            <RequireRole roles={['admin', 'sales']}>
              <QuotationEditorPage />
            </RequireRole>
          }
        />
        <Route path="/quotations/:id" element={<QuotationDetailPage />} />
        <Route
          path="/users"
          element={
            <RequireRole roles={['admin']}>
              <UsersPage />
            </RequireRole>
          }
        />
      </Route>

      <Route
        path="/access-denied"
        element={
          <SimpleStatePage
            titleKey="accessDenied.title"
            bodyKey="accessDenied.body"
            linkKey="accessDenied.home"
          />
        }
      />
      <Route
        path="*"
        element={
          <SimpleStatePage
            titleKey="notFound.title"
            bodyKey="notFound.body"
            linkKey="notFound.home"
          />
        }
      />
    </Routes>
  )
}

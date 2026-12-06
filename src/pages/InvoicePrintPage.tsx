import { Navigate, useParams } from 'react-router-dom'

export function InvoicePrintPage() {
  const { id = '' } = useParams<{ id: string }>()
  return <Navigate to={`/invoices/${id}`} replace />
}

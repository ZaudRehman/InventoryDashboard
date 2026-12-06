import { Navigate, useParams } from 'react-router-dom'

export function QuotationPrintPage() {
  const { id = '' } = useParams<{ id: string }>()
  return <Navigate to={`/quotations/${id}`} replace />
}

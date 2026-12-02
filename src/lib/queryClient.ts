import { QueryClient } from '@tanstack/react-query'

function isAuthFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { status?: number; code?: string }
  return candidate.status === 401 || candidate.status === 403 || candidate.code === '42501'
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => (isAuthFailure(error) ? false : failureCount < 2),
    },
    mutations: { retry: 0 },
  },
})

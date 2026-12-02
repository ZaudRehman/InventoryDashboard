const PLACEHOLDER_MARKERS = ['your-', 'placeholder', 'change-me']

export interface ResolvedEnv {
  url: string
  anonKey: string
  configured: boolean
  problem: string | null
}

/**
 * Validates configuration without throwing, so the app can render a helpful
 * setup screen instead of crashing on first load.
 */
export function resolveEnv(raw: ImportMetaEnv): ResolvedEnv {
  const url = (raw.VITE_SUPABASE_URL ?? '').trim()
  const anonKey = (raw.VITE_SUPABASE_ANON_KEY ?? '').trim()

  const problems: string[] = []

  if (!url) {
    problems.push('VITE_SUPABASE_URL is missing.')
  } else {
    try {
      const parsed = new URL(url)
      const secure = parsed.protocol === 'https:' || parsed.hostname === 'localhost'
      if (!secure) problems.push('VITE_SUPABASE_URL must use https (http is allowed for localhost only).')
      if (PLACEHOLDER_MARKERS.some((m) => parsed.hostname.includes(m))) {
        problems.push('VITE_SUPABASE_URL is still the example value.')
      }
    } catch {
      problems.push('VITE_SUPABASE_URL is not a valid URL.')
    }
  }

  if (!anonKey) {
    problems.push('VITE_SUPABASE_ANON_KEY is missing.')
  } else if (
    anonKey.length < 20 ||
    PLACEHOLDER_MARKERS.some((m) => anonKey.toLowerCase().includes(m))
  ) {
    problems.push('VITE_SUPABASE_ANON_KEY is still the example value or is too short.')
  }

  return {
    url: problems.length === 0 ? url : 'https://invalid.invalid',
    anonKey: problems.length === 0 ? anonKey : 'invalid-configuration',
    configured: problems.length === 0,
    problem: problems.length === 0 ? null : problems.join(' '),
  }
}

export const env = resolveEnv(import.meta.env)

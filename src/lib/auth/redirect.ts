/**
 * Only same-origin relative paths may be used as post-login redirects.
 * This blocks `//evil.com`, `https://…`, backslash tricks and control chars.
 */
export function sanitizeNext(raw: string | null | undefined): string {
  if (!raw) return '/'
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/'
  if (raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return '/'

  const origin = window.location.origin
  try {
    const url = new URL(raw, origin)
    if (url.origin !== origin) return '/'
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return '/'
  }
}

export function nextParam(search: string): string | null {
  return new URLSearchParams(search).get('next')
}

import type { TranslationKey } from '../i18n'

interface ErrorLike {
  code?: string
  status?: number
  message?: string
  name?: string
}

function asErrorLike(error: unknown): ErrorLike {
  if (!error || typeof error !== 'object') return {}
  return error as ErrorLike
}

/**
 * Maps library errors to stable translation keys. Raw provider messages are
 * never shown to users: they can leak account existence or internal detail.
 */
export function authErrorKey(error: unknown): TranslationKey {
  const candidate = asErrorLike(error)
  const code = (candidate.code ?? '').toLowerCase()
  const message = (candidate.message ?? '').toLowerCase()

  if (candidate.status === 429 || code.includes('rate') || code === 'over_request_rate_limit') {
    return 'auth.error.tooManyRequests'
  }
  if (code === 'invalid_credentials' || message.includes('invalid login credentials')) {
    return 'auth.error.invalidCredentials'
  }
  if (code === 'email_not_confirmed' || message.includes('email not confirmed')) {
    return 'auth.error.emailNotConfirmed'
  }
  if (code === 'weak_password' || message.includes('weak password')) {
    return 'auth.error.weakPassword'
  }
  if (code === 'user_already_exists' || message.includes('already registered')) {
    return 'auth.error.emailExists'
  }
  if (
    code === 'otp_expired' ||
    code === 'invalid_token' ||
    message.includes('expired') ||
    message.includes('invalid token')
  ) {
    return 'auth.error.linkExpired'
  }
  if (
    code === '42501' ||
    code === 'permission_denied' ||
    message.includes('not authorized') ||
    message.includes('permission denied')
  ) {
    return 'auth.error.permission'
  }
  if (
    candidate.name === 'TypeError' ||
    message.includes('fetch') ||
    message.includes('network')
  ) {
    return 'auth.error.offline'
  }
  return 'auth.error.generic'
}

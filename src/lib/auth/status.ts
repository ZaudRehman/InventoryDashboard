import type { Profile } from '../../types/database'
import type { TranslationKey } from '../i18n'

export type ProfileStatus = 'active' | 'pending' | 'disabled'

export function profileStatus(profile: Profile): ProfileStatus {
  if (!profile.is_active) return profile.disabled_at ? 'disabled' : 'pending'
  return 'active'
}

export const STATUS_LABEL: Record<ProfileStatus, TranslationKey> = {
  active: 'status.active',
  pending: 'status.pending',
  disabled: 'status.disabled',
}

export const STATUS_TONE: Record<ProfileStatus, 'success' | 'warning' | 'danger'> = {
  active: 'success',
  pending: 'warning',
  disabled: 'danger',
}

import { z } from 'zod'

/**
 * Validation messages are translation keys, never display text. The UI passes
 * them to t(), so validation works identically in English and Arabic.
 */

export const emailSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
  z.email({ error: 'validation.emailInvalid' }),
)

export const passwordSchema = z
  .string()
  .min(8, 'validation.passwordMin')
  .max(72, 'validation.passwordMax')
  .regex(/[A-Za-z]/, 'validation.passwordLetter')
  .regex(/[0-9]/, 'validation.passwordNumber')

export const fullNameSchema = z
  .string()
  .trim()
  .min(2, 'validation.nameMin')
  .max(120, 'validation.nameMax')

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'validation.passwordRequired'),
})

export const signUpSchema = z
  .object({
    fullName: fullNameSchema,
    email: emailSchema,
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    error: 'validation.passwordMismatch',
    path: ['confirmPassword'],
  })

export const resetPasswordSchema = z.object({ email: emailSchema })

export const updatePasswordSchema = z
  .object({
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    error: 'validation.passwordMismatch',
    path: ['confirmPassword'],
  })

export const profileNameSchema = z.object({ fullName: fullNameSchema })

export type ValidationErrors<T> = Partial<Record<keyof T, string>>

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; errors: ValidationErrors<T> }

/** Returns field -> translation key for the first issue on each field. */
export function validate<T>(schema: z.ZodType<T>, value: unknown): ValidationResult<T> {
  const result = schema.safeParse(value)
  if (result.success) return { ok: true, data: result.data }

  const errors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const field = issue.path[0]
    if (field === undefined) continue
    const key = String(field)
    if (!(key in errors)) errors[key] = String(issue.message)
  }
  return { ok: false, errors: errors as ValidationErrors<T> }
}

import { createClient } from '@supabase/supabase-js'
import type { Database } from '../types/database'
import { env } from './env'

/**
 * Browser client. Only the publishable anon key is used here; privileged
 * operations are performed by Postgres functions that verify the caller's role.
 */
export const supabase = createClient<Database>(env.url, env.anonKey, {
  auth: {
    flowType: 'pkce',
    // The callback page exchanges the code explicitly so we can route by
    // confirmation/recovery type and strip the code from the URL afterwards.
    detectSessionInUrl: false,
    persistSession: true,
    autoRefreshToken: true,
  },
  global: {
    headers: { 'X-Client-Info': 'inventory-dashboard' },
  },
})

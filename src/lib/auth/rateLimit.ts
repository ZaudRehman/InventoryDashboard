export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

interface AttemptState {
  count: number
  firstAt: number
}

const STORAGE_KEY = 'stock-dashboard:login-attempts'
const WINDOW_MS = 15 * 60 * 1000

export interface LoginBackoff {
  failures: () => number
  recordFailure: () => number
  clear: () => void
  delayMs: () => number
}

/**
 * A courtesy delay after repeated failures. This is NOT a security control —
 * real rate limiting is enforced by Supabase Auth (see supabase/README.md).
 */
export function createLoginBackoff(storage: StorageLike, now: () => number): LoginBackoff {
  function read(): AttemptState {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return { count: 0, firstAt: now() }
    try {
      const parsed = JSON.parse(raw) as Partial<AttemptState>
      const count = typeof parsed.count === 'number' ? parsed.count : 0
      const firstAt = typeof parsed.firstAt === 'number' ? parsed.firstAt : now()
      if (count < 0 || now() - firstAt >= WINDOW_MS) return { count: 0, firstAt: now() }
      return { count, firstAt }
    } catch {
      return { count: 0, firstAt: now() }
    }
  }

  function write(state: AttemptState): void {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
      // Storage can be blocked; the provider-side limit still applies.
    }
  }

  return {
    failures: () => read().count,
    recordFailure: () => {
      const state = read()
      const next = { count: state.count + 1, firstAt: state.count === 0 ? now() : state.firstAt }
      write(next)
      return next.count
    },
    clear: () => {
      try {
        storage.removeItem(STORAGE_KEY)
      } catch {
        // Ignore blocked storage.
      }
    },
    delayMs: () => {
      const count = read().count
      if (count < 3) return 0
      return Math.min(30_000, 500 * 2 ** (count - 3))
    },
  }
}

function browserStorage(): StorageLike {
  if (typeof window === 'undefined' || !window.sessionStorage) {
    const memory = new Map<string, string>()
    return {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => void memory.set(key, value),
      removeItem: (key) => void memory.delete(key),
    }
  }
  return window.sessionStorage
}

export const loginBackoff = createLoginBackoff(browserStorage(), () => Date.now())

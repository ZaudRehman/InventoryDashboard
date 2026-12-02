import { beforeEach, describe, expect, it } from 'vitest'
import { createLoginBackoff, type StorageLike } from '../src/lib/auth/rateLimit'

function memoryStorage(): StorageLike {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  }
}

describe('login backoff', () => {
  let clock: number
  let storage: StorageLike
  let backoff: ReturnType<typeof createLoginBackoff>

  beforeEach(() => {
    clock = 1_000_000
    storage = memoryStorage()
    backoff = createLoginBackoff(storage, () => clock)
  })

  it('does not delay the first attempts', () => {
    backoff.recordFailure()
    backoff.recordFailure()
    expect(backoff.delayMs()).toBe(0)
  })

  it('increases the delay after repeated failures', () => {
    for (let i = 0; i < 5; i++) backoff.recordFailure()
    expect(backoff.delayMs()).toBe(2000)
  })

  it('caps the delay', () => {
    for (let i = 0; i < 40; i++) backoff.recordFailure()
    expect(backoff.delayMs()).toBe(30_000)
  })

  it('resets after the window expires', () => {
    backoff.recordFailure()
    backoff.recordFailure()
    backoff.recordFailure()
    expect(backoff.delayMs()).toBe(500)
    clock += 15 * 60 * 1000 + 1
    expect(backoff.delayMs()).toBe(0)
    expect(backoff.failures()).toBe(0)
  })

  it('clears on a successful login', () => {
    backoff.recordFailure()
    backoff.recordFailure()
    backoff.recordFailure()
    backoff.clear()
    expect(backoff.delayMs()).toBe(0)
  })

  it('ignores corrupt stored state', () => {
    storage.setItem('stock-dashboard:login-attempts', '{bad json')
    expect(backoff.delayMs()).toBe(0)
  })
})

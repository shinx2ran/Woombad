/**
 * SPEC 7.38.2: a read is not repeated by supabase-js. It repeats a failed GET three times with waits of 1, 2 and 4
 * seconds, so every read in a save cost about 7 seconds on a dropped signal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('VITE_SUPABASE_URL', 'https://contoh.supabase.co')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'kunci-contoh')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('the Supabase client on a dropped connection', () => {
  it('asks once and reports at once', async () => {
    const fetch = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))
    vi.stubGlobal('fetch', fetch)
    const { getSupabase } = await import('./supabase')
    const { error } = await getSupabase().from('payments').select('*')
    expect(error?.message).toMatch(/Failed to fetch/)
    expect(fetch).toHaveBeenCalledTimes(1)
  }, 20_000)
})

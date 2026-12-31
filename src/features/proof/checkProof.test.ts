import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
const mode = { configured: true }
vi.mock('../../lib/supabase', () => ({
  get isSupabaseConfigured() {
    return mode.configured
  },
  getSupabase: () => ({ functions: { invoke } }),
}))

import { checkProof } from './checkProof'

// Bukti bayar, the app side. Invented data only.
const PATH = 'org-1/bukti/a.jpg'

beforeEach(() => {
  mode.configured = true
})
afterEach(() => invoke.mockReset())

describe('checkProof', () => {
  it('Mode Demo calls nothing', async () => {
    mode.configured = false
    await expect(checkProof('org-1', PATH)).resolves.toEqual({ status: 'pending', note: '' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('returns what the server decided', async () => {
    invoke.mockResolvedValue({ data: { status: 'mismatch', note: 'Beda.', expected_total: 1, read: null }, error: null })
    await expect(checkProof('org-1', PATH)).resolves.toEqual({ status: 'mismatch', note: 'Beda.' })
    expect(invoke).toHaveBeenCalledWith('check-proof', { body: { orgId: 'org-1', proofPath: PATH } })
  })

  it.each([
    ['an error reply', { data: null, error: new Error('503') }],
    ['an unknown status', { data: { status: 'ok', note: 'x' }, error: null }],
    ['no data', { data: null, error: null }],
  ])('stays pending, without throwing, on %s', async (_name, res) => {
    invoke.mockResolvedValue(res)
    await expect(checkProof('org-1', PATH)).resolves.toEqual({ status: 'pending', note: '' })
  })

  it('stays pending when the call itself fails', async () => {
    invoke.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(checkProof('org-1', PATH)).resolves.toEqual({ status: 'pending', note: '' })
  })
})

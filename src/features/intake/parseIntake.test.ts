import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js'

const invoke = vi.fn()
const mode = { configured: true }
vi.mock('../../lib/supabase', () => ({
  get isSupabaseConfigured() {
    return mode.configured
  },
  getSupabase: () => ({ functions: { invoke } }),
}))

import { ParseIntakeError, parseIntake } from './parseIntake'

// Pesan bibi, the app side. Invented data only.
const args = { orgId: 'org-1', text: 'check in kmr 1d bayar 250rb', today: '2026-12-31', roomNames: ['D1', 'D2'] }
const httpError = (status: number, body: unknown) => ({ data: null, error: new FunctionsHttpError(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) })
const checkin = { kind: 'checkin', room: '2d', tenant_name: 'Sari', start_date: '2026-12-31', period_type: 'daily', quantity: 1, rent_total: 250000, deposit: null, method: null, extras: [] }

beforeEach(() => {
  mode.configured = true
})
afterEach(() => invoke.mockReset())

describe('parseIntake', () => {
  it('Mode Demo reads on the device and sends nothing', async () => {
    mode.configured = false
    const out = await parseIntake(args)
    expect(out).toMatchObject({ engine: 'rules', entries: [{ kind: 'checkin', room: 'D1', rent_total: 250000 }] })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Mode Online sends the message and checks the reply', async () => {
    invoke.mockResolvedValue({ data: { result: { entries: [checkin], unclear: ['Deposit tidak disebut'], notes: '' } }, error: null })
    const out = await parseIntake({ ...args, roomNames: ['D1', 'D2', 'D2', 'Kamar dengan nama yang sangat panjang'] })
    expect(out).toEqual({ engine: 'ai', entries: [{ ...checkin, room: 'D2' }], unclear: ['Deposit tidak disebut'], notes: '' })
    expect(invoke).toHaveBeenCalledWith('parse-intake', { body: { orgId: 'org-1', text: args.text, today: '2026-12-31', rooms: ['D1', 'D2'] }, signal: undefined })
  })

  it.each([
    ['no connection', { data: null, error: new FunctionsFetchError(new TypeError('Failed to fetch')) }],
    ['not deployed', httpError(404, 'Not found')],
    ['no key yet', httpError(503, { error: 'not_configured', message: 'Kredit API Claude habis.' })],
  ])('falls back to the rules: %s', async (_name, res) => {
    invoke.mockResolvedValue(res)
    const out = await parseIntake(args)
    expect(out.engine).toBe('rules')
    expect(out.entries).toHaveLength(1)
    expect(out.notes).toMatch(/tanpa AI/)
  })

  it('falls back when the call itself fails to fetch', async () => {
    invoke.mockRejectedValue(new TypeError('Load failed'))
    await expect(parseIntake(args)).resolves.toMatchObject({ engine: 'rules' })
  })

  it("surfaces other failures with the function's own message", async () => {
    invoke.mockResolvedValue(httpError(429, { error: 'busy', message: 'Layanan pembaca sedang sibuk.' }))
    await expect(parseIntake(args)).rejects.toMatchObject({ code: 'busy', message: 'Layanan pembaca sedang sibuk.' })
    invoke.mockResolvedValue(httpError(403, { error: 'forbidden', message: 'Anda bukan anggota kos ini.' }))
    await expect(parseIntake(args)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('gives a plain message for a gateway error or a broken reply', async () => {
    for (const res of [httpError(503, { code: 'BOOT_ERROR', message: 'Function failed to start' }), httpError(500, 'boom'), { data: {}, error: null }, { data: { result: { entries: 'x' } }, error: null }]) {
      invoke.mockResolvedValue(res)
      const err = await parseIntake(args).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ParseIntakeError)
      expect((err as ParseIntakeError).code).toBe('upstream')
    }
  })

  it('an aborted request gives neither a result nor a fallback', async () => {
    const controller = new AbortController()
    invoke.mockImplementation(async () => {
      controller.abort()
      return { data: null, error: new FunctionsFetchError(new DOMException('aborted', 'AbortError')) }
    })
    await expect(parseIntake({ ...args, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    await expect(parseIntake({ ...args, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})

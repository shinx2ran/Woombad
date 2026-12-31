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

import { ParseIntakeError, PARSE_TIMEOUT_MS, parseIntake, SLOW_NOTE } from './parseIntake'

// Pesan bibi, the app side. Invented data only.
const args = { orgId: 'org-1', text: 'check in kmr 1d bayar 250rb', today: '2026-12-31', roomNames: ['D1', 'D2'] }
const httpError = (status: number, body: unknown) => ({ data: null, error: new FunctionsHttpError(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) })
const checkin = { kind: 'checkin', room: '2d', tenant_name: 'Sari', start_date: '2026-12-31', period_type: 'daily', quantity: 1, rent_total: 250000, paid_amount: null, deposit: null, method: null, extras: [] }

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
    // the server sent no chat answer: the app writes its own
    expect(out).toEqual({ engine: 'ai', entries: [{ ...checkin, room: 'D2' }], unclear: ['Deposit tidak disebut'], notes: '', reply: expect.stringContaining('Terbaca: check-in kamar D2') })
    expect(invoke).toHaveBeenCalledWith('parse-intake', { body: { orgId: 'org-1', text: args.text, today: '2026-12-31', rooms: ['D1', 'D2'] }, signal: expect.any(AbortSignal) })
  })

  it('sends the earlier messages and the draft along, within the limits, and keeps the answer', async () => {
    invoke.mockResolvedValue({ data: { result: { entries: [checkin], unclear: [], notes: '', reply: 'Tunai atau transfer?' } }, error: null })
    const history = [...Array.from({ length: 14 }, (_, i) => ({ role: 'user' as const, content: `pesan ${i}` })), { role: 'assistant' as const, content: 'a'.repeat(3_000) }, { role: 'user' as const, content: '  ' }]
    const draft = Array.from({ length: 6 }, () => ({ ...checkin, kind: 'checkin' as const, period_type: 'daily' as const }))
    const out = await parseIntake({ ...args, history, draft })
    expect(out.reply).toBe('Tunai atau transfer?')
    const { body } = invoke.mock.calls[0][1]
    expect(body.history).toHaveLength(12)
    expect(body.history[0].content).toBe('pesan 3')
    expect(body.history[11].content).toHaveLength(2_000)
    expect(body.draft).toHaveLength(5)
  })

  it('without a server, a short answer is filled into the draft', async () => {
    invoke.mockResolvedValue({ data: null, error: new FunctionsFetchError(new TypeError('Failed to fetch')) })
    const draft = [{ ...checkin, kind: 'checkin' as const, period_type: 'daily' as const, room: 'D2' }]
    const out = await parseIntake({ ...args, text: 'tunai', draft })
    expect(out).toMatchObject({ engine: 'rules', entries: [{ ...draft[0], method: 'cash' }] })
    expect(out.reply).toContain('foto bukti bayar')
    expect(out.notes).toMatch(/tanpa AI/)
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

  it('reads on the device when the server has not answered after 20 seconds, and gives up the call', async () => {
    vi.useFakeTimers()
    try {
      let sent: AbortSignal | undefined
      invoke.mockImplementation((_name, opts: { signal: AbortSignal }) => {
        sent = opts.signal
        return new Promise(() => {})
      })
      let done: Awaited<ReturnType<typeof parseIntake>> | undefined
      void parseIntake(args).then((r) => (done = r))
      await vi.advanceTimersByTimeAsync(PARSE_TIMEOUT_MS - 1)
      expect(done).toBeUndefined()
      expect(sent?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(done).toMatchObject({ engine: 'rules', notes: SLOW_NOTE, entries: [{ kind: 'checkin', room: 'D1', rent_total: 250000 }] })
      expect(sent?.aborted).toBe(true)
      expect(PARSE_TIMEOUT_MS).toBe(20_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a reading without the DP the message states is not left as paid in full', async () => {
    invoke.mockResolvedValue({ data: { result: { entries: [{ ...checkin, rent_total: 700_000, deposit: 200_000 }], unclear: [], notes: '' } }, error: null })
    const out = await parseIntake({ ...args, text: 'check in kmr 2d dp 100rb dari 700rb, deposit 200rb' })
    expect(out.entries[0]).toMatchObject({ rent_total: 700_000, paid_amount: 0, deposit_unpaid: true })
    expect(out.unclear.join(' ')).toContain('jumlah yang sudah diterima tidak jelas')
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

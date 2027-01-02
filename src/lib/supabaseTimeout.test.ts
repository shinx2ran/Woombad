/**
 * A request on a phone with one bar of signal can hang for good, with "Simpan" spinning: writes give up after a while
 * (SPEC 7.38). What is said then must not claim that nothing was saved, and the write must still count as a lost
 * connection, so an offline action queues it and the sender recognises it by its id if it did arrive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorMessage, isFetchFailure, SLOW_SERVER_MESSAGE } from './networkError'
import { translateDbError } from './repo/supabaseRepo'
import { FILE_TIMEOUT_MS, READ_TIMEOUT_MS, WRITE_TIMEOUT_MS, watchedFetch } from './supabase'

/** a server that never answers, only gives up when it is told to */
const silent: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  })

const call = (path: string, method: string, signal?: AbortSignal) => {
  const result: { error?: Error } = {}
  void watchedFetch(`https://x.supabase.co${path}`, { method, signal }, silent).catch((err: Error) => {
    result.error = err
  })
  return result
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('watchedFetch gives up', () => {
  it('a write after 30 seconds, as a lost connection that may have arrived', async () => {
    const result = call('/rest/v1/payments', 'POST')
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS - 1)
    expect(result.error).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(isFetchFailure(result.error)).toBe(true)
    // what supabase-js hands on: "TypeError: Failed to fetch: …"
    const shown = translateDbError({ message: `TypeError: ${result.error!.message}` })
    expect(shown).toBe(SLOW_SERVER_MESSAGE)
    expect(shown).not.toMatch(/belum tersimpan|tidak tersimpan/i)
    expect(isFetchFailure(new Error(shown))).toBe(true)
    expect(errorMessage(new Error(shown), 'gagal')).toBe(SLOW_SERVER_MESSAGE)
  })

  it('a photo upload and an AI function get longer', async () => {
    const upload = call('/storage/v1/object/proof/a.jpg', 'POST')
    const scan = call('/functions/v1/scan-ktp', 'POST')
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS * 2)
    expect([upload.error, scan.error]).toEqual([undefined, undefined])
    await vi.advanceTimersByTimeAsync(FILE_TIMEOUT_MS)
    expect(isFetchFailure(upload.error)).toBe(true)
    expect(isFetchFailure(scan.error)).toBe(true)
  })

  // a signal that takes requests and never answers must end in the copy on the phone, not in a spinner
  it('a read of the data, and the membership, as a plain lost connection that supabase-js does not retry', async () => {
    const read = call('/rest/v1/leases?select=*', 'GET')
    const member = call('/rest/v1/rpc/ensure_membership', 'POST')
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1)
    expect([read.error, member.error]).toEqual([undefined, undefined])
    await vi.advanceTimersByTimeAsync(1)
    for (const { error } of [read, member]) {
      expect(isFetchFailure(error)).toBe(true)
      expect((error as Error & { code?: string }).code).toBe('ABORT_ERR')
      const shown = translateDbError({ message: `TypeError: ${error!.message}` })
      expect(isFetchFailure(new Error(shown))).toBe(true)
      // nothing was being saved: no "check before saving again"
      expect(shown).not.toBe(SLOW_SERVER_MESSAGE)
    }
  })

  it('never the sign-in or a file download, and a caller’s own abort stays an abort', async () => {
    const read = call('/storage/v1/object/proof/a.jpg', 'GET')
    const auth = call('/auth/v1/token', 'POST')
    const stop = new AbortController()
    const mine = call('/rest/v1/payments', 'POST', stop.signal)
    stop.abort()
    await vi.advanceTimersByTimeAsync(FILE_TIMEOUT_MS * 2)
    expect([read.error, auth.error]).toEqual([undefined, undefined])
    expect(mine.error?.name).toBe('AbortError')
  })
})

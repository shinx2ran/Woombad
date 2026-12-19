// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { setMirrorForTests } from '../lib/offline/mirror'
import { setOutboxForTests } from '../lib/offline/outbox'
import { expense, makeDevice, setOnline } from '../lib/offline/outbox.testkit'
import { countUnsent, useSyncState, useUnsentCount } from './useOfflineQueue'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  cleanup()
  setOutboxForTests(null)
  setMirrorForTests(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the offline queue for screens', () => {
  it('counts waiting records live, and a disabled hook (Mode Demo) stays empty without touching the device', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setMirrorForTests(mirror)
    setOutboxForTests(outbox)
    await outbox.load()
    const on = renderHook(() => useUnsentCount(true))
    const off = renderHook(() => useSyncState(false))
    expect(on.result.current).toBe(0)
    setOnline(false)
    await act(async () => {
      await repo.insert('expenses', expense(5_000))
      await repo.insert('expenses', expense(6_000))
    })
    expect(on.result.current).toBe(2)
    expect(await countUnsent()).toBe(2)
    expect(off.result.current).toMatchObject({ pending: 0, held: 0, running: false })
  })
})

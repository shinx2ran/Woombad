// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REFRESH_EVERY_MS, startMirrorRefresh } from './refresh'

describe('startMirrorRefresh', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function env(over: Partial<{ online: boolean; visible: boolean }> = {}) {
    const state = { online: true, visible: true, ...over }
    return { state, env: { isOnline: () => state.online, isVisible: () => state.visible, now: () => Date.now() } }
  }

  it('runs once after the start, then at most every ten minutes while visible and online', async () => {
    const refresh = vi.fn(async () => undefined)
    const { env: e, state } = env()
    const stop = startMirrorRefresh(refresh, e, 100)
    await vi.advanceTimersByTimeAsync(150)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(REFRESH_EVERY_MS - 60_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    state.visible = false
    await vi.advanceTimersByTimeAsync(REFRESH_EVERY_MS)
    expect(refresh).toHaveBeenCalledTimes(1)
    state.visible = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(REFRESH_EVERY_MS * 2)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('does not run while offline, runs when the browser comes back online, and swallows errors', async () => {
    const refresh = vi.fn(async () => {
      throw new Error('boom')
    })
    const { env: e, state } = env({ online: false })
    const stop = startMirrorRefresh(refresh, e, 100)
    await vi.advanceTimersByTimeAsync(150)
    expect(refresh).not.toHaveBeenCalled()
    state.online = true
    globalThis.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(1)
    stop()
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { ServerStatus } from '../lib/supabase'
import { formatDateTime } from '../lib/format'

const ctx: { isLocalMode: boolean; server: ServerStatus } = { isLocalMode: false, server: 'ok' }
vi.mock('../hooks/useOrg', () => ({ useOrg: () => ({ isLocalMode: ctx.isLocalMode }) }))
vi.mock('../components/serverStatus', () => ({ useServerStatus: () => ctx.server }))

import { OfflineBanner } from './OfflineBanner'

const SYNCED = '2026-12-19T03:00:00.000Z'

function setBrowserOnline(online: boolean) {
  vi.stubGlobal('navigator', { onLine: online })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

describe('OfflineBanner', () => {
  beforeEach(() => {
    Object.assign(ctx, { isLocalMode: false, server: 'ok' })
    vi.stubGlobal('navigator', { onLine: true })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('shows nothing while the connection works', () => {
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says when the copy was made while the browser is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect((await screen.findByRole('status')).textContent).toBe(
      `Offline. Menampilkan data terakhir (disinkronkan ${formatDateTime(SYNCED)}). Perubahan belum bisa disimpan sampai online.`,
    )
  })

  it('says so when this device never made a copy', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    render(<OfflineBanner readLastSync={async () => null} />)
    expect((await screen.findByRole('status')).textContent).toBe('Offline. Data belum pernah disimpan di perangkat ini.')
  })

  it('shows when the last request to the server got no answer, and goes away when a request succeeds again', async () => {
    ctx.server = 'unreachable'
    const { rerender } = render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(await screen.findByRole('status')).toBeTruthy()
    ctx.server = 'ok'
    rerender(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('appears and disappears with the browser connection', async () => {
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => setBrowserOnline(false))
    expect(await screen.findByRole('status')).toBeTruthy()
    await act(async () => setBrowserOnline(true))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('never shows in Mode Demo', async () => {
    ctx.isLocalMode = true
    ctx.server = 'unreachable'
    vi.stubGlobal('navigator', { onLine: false })
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    await act(async () => undefined)
    expect(screen.queryByRole('status')).toBeNull()
  })
})

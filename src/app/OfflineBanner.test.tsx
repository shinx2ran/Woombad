// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render as rtlRender, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ReactElement } from 'react'
import type { ServerStatus } from '../lib/supabase'
import { formatDateTime } from '../lib/format'

const ctx: { isLocalMode: boolean; server: ServerStatus; pending: number; held: number; path: string; inputOnly?: boolean } = { isLocalMode: false, server: 'ok', pending: 0, held: 0, path: '/dashboard' }
vi.mock('../hooks/useOrg', () => ({ useOrg: () => ({ isLocalMode: ctx.isLocalMode, inputOnly: ctx.inputOnly }) }))
vi.mock('../components/serverStatus', () => ({ useServerStatus: () => ctx.server }))
// the queue as the screens see it; Mode Demo (enabled false) always sees an empty one
vi.mock('../hooks/useOfflineQueue', () => ({
  useSyncState: (enabled: boolean) => ({ pending: enabled ? ctx.pending : 0, held: enabled ? ctx.held : 0, running: false, lastResult: null, renumbered: [] }),
}))

import { OfflineBanner } from './OfflineBanner'

// the banner links to the "Belum terkirim" screen
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: ({ children }) => <MemoryRouter initialEntries={[ctx.path]}>{children}</MemoryRouter> })

const SYNCED = '2026-12-19T03:00:00.000Z'

function setBrowserOnline(online: boolean) {
  vi.stubGlobal('navigator', { onLine: online })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

describe('OfflineBanner', () => {
  beforeEach(() => {
    Object.assign(ctx, { isLocalMode: false, server: 'ok', pending: 0, held: 0, path: '/dashboard', inputOnly: false })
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
      `Offline. Menampilkan data terakhir (disinkronkan ${formatDateTime(SYNCED)}). Pembayaran, pengeluaran, dan penghuni baru tetap bisa dicatat; terkirim otomatis saat online.`,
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

  it('offline, says that payments, expenses and new tenants can still be recorded', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    const text = (await screen.findByRole('status')).textContent ?? ''
    expect(text).toContain('Pembayaran, pengeluaran, dan penghuni baru tetap bisa dicatat; terkirim otomatis saat online.')
    expect(text).not.toContain('belum bisa disimpan')
  })
})

describe('OfflineBanner: records that have not reached the server', () => {
  beforeEach(() => {
    Object.assign(ctx, { isLocalMode: false, server: 'ok', pending: 0, held: 0, path: '/dashboard' })
    vi.stubGlobal('navigator', { onLine: true })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('online with records waiting: a line with the count and a link to the list', () => {
    ctx.pending = 3
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(screen.getByText('3 catatan belum terkirim')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Lihat' }).getAttribute('href')).toBe('/belum-terkirim')
    expect(screen.queryByText(/ditahan/)).toBeNull()
  })

  it('offline with records waiting: both the offline note and the count', async () => {
    ctx.pending = 1
    vi.stubGlobal('navigator', { onLine: false })
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(await screen.findByText(/^Offline\. Menampilkan data terakhir/)).toBeTruthy()
    expect(screen.getByText('1 catatan belum terkirim')).toBeTruthy()
  })

  it('held records: a warning that needs the owner’s decision, with the link', () => {
    ctx.held = 2
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    const warning = screen.getByText('2 catatan ditahan: perlu keputusan Anda')
    expect(warning).toBeTruthy()
    // warning style, not the plain note
    expect(warning.closest('[role="status"]')!.className).toContain('orange')
    expect(screen.getByRole('link', { name: 'Lihat' }).getAttribute('href')).toBe('/belum-terkirim')
    expect(screen.queryByText(/belum terkirim/)).toBeNull()
  })

  it('waiting and held at once show both lines', () => {
    ctx.pending = 4
    ctx.held = 1
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(screen.getByText('4 catatan belum terkirim')).toBeTruthy()
    expect(screen.getByText('1 catatan ditahan: perlu keputusan Anda')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Lihat' })).toHaveLength(2)
  })

  it('shows nothing when the queue is empty, and not on the list screen itself', () => {
    const { unmount } = render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(screen.queryByText(/catatan/)).toBeNull()
    unmount()
    ctx.pending = 2
    ctx.held = 1
    ctx.path = '/belum-terkirim'
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    expect(screen.queryByText(/catatan/)).toBeNull()
  })

  it('never in Mode Demo, whatever the queue says', async () => {
    ctx.isLocalMode = true
    ctx.pending = 5
    ctx.held = 2
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    await act(async () => undefined)
    expect(screen.queryByText(/catatan/)).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })
})

// SPEC 7.38, UI standard: buttons of 56px at least, verb and object
describe('OfflineBanner for a "Hanya input" member', () => {
  beforeEach(() => {
    Object.assign(ctx, { isLocalMode: false, server: 'ok', pending: 2, held: 1, path: '/catat', inputOnly: true })
    vi.stubGlobal('navigator', { onLine: true })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('opens the list with large full-width buttons', () => {
    render(<OfflineBanner readLastSync={async () => SYNCED} />)
    const links = screen.getAllByRole('link')
    expect(links.map((a) => a.textContent)).toEqual(['Lihat yang belum terkirim', 'Lihat yang ditahan'])
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('/belum-terkirim')
      expect(link.className).toContain('min-h-14')
      expect(link.className).toContain('w-full')
    }
  })
})

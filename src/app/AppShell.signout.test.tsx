// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'

const signOut = vi.fn(async () => undefined)
const ctx = { unsent: 0, isLocalMode: false }
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ auth: { signOut }, session: { user: { id: 'u1', email: 'a@b.c' } } }) }))
vi.mock('../hooks/useOrg', () => ({ useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, role: 'owner', isLocalMode: ctx.isLocalMode }) }))
vi.mock('../hooks/useOfflineQueue', () => ({ useUnsentCount: (enabled: boolean) => (enabled ? ctx.unsent : 0) }))
vi.mock('./PropertySwitcher', () => ({ PropertySwitcher: () => null }))
vi.mock('./BackupReminderBanner', () => ({ BackupReminderBanner: () => null }))
vi.mock('./OfflineBanner', () => ({ OfflineBanner: () => null }))
vi.mock('./appUpdate', () => ({ appUpdater: { applyIfIdle: () => undefined } }))
vi.mock('./pageTransitions', () => ({ reportRenderedLocation: () => undefined }))

import { AppShell } from './AppShell'

function mount() {
  const router = createMemoryRouter([{ element: <AppShell />, children: [{ path: '/dashboard', element: <p>Dashboard</p> }, { path: '/login', element: <p>Masuk</p> }, { path: '/belum-terkirim', element: <p>Daftar</p> }] }], {
    initialEntries: ['/dashboard'],
  })
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(() => {
  ctx.unsent = 0
  ctx.isLocalMode = false
  signOut.mockClear()
})
afterEach(cleanup)

describe('AppShell: Keluar', () => {
  it('both Keluar buttons ask first, and name the unsent records when there are some', async () => {
    ctx.unsent = 3
    mount()
    for (const button of screen.getAllByRole('button', { name: /^Keluar$/ })) {
      fireEvent.click(button)
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByText('Ada 3 catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.')).toBeTruthy()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
    expect(signOut).not.toHaveBeenCalled()
  })

  it('"Keluar dan hapus" signs out and opens the login page', async () => {
    ctx.unsent = 1
    const router = mount()
    fireEvent.click(screen.getAllByRole('button', { name: /^Keluar$/ })[0])
    fireEvent.click(await screen.findByRole('button', { name: 'Keluar dan hapus' }))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
  })

  it('without unsent records the question is the plain one', async () => {
    mount()
    fireEvent.click(screen.getAllByRole('button', { name: /^Keluar$/ })[0])
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Anda perlu masuk lagi untuk membuka aplikasi.')).toBeTruthy()
    expect(within(dialog).queryByText(/belum terkirim/)).toBeNull()
  })

  it('the menu shows "Belum terkirim" only while records wait, and never in Mode Demo', () => {
    mount()
    expect(screen.queryByRole('link', { name: /Belum terkirim/ })).toBeNull()
    cleanup()
    ctx.unsent = 2
    mount()
    expect(screen.getAllByRole('link', { name: /Belum terkirim/ }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: /Belum terkirim/ })[0].getAttribute('href')).toBe('/belum-terkirim')
    cleanup()
    ctx.isLocalMode = true
    mount()
    expect(screen.queryByRole('link', { name: /Belum terkirim/ })).toBeNull()
  })
})

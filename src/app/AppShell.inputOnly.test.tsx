// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'

const ctx = { inputOnly: true }
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ auth: { signOut: vi.fn() }, session: { user: { id: 'u1', email: 'a@b.c' } } }) }))
vi.mock('../hooks/useOrg', () => ({ useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, role: 'staff', inputOnly: ctx.inputOnly, isLocalMode: false }) }))
const queue = { unsent: 0 }
vi.mock('../hooks/useOfflineQueue', () => ({ useUnsentCount: () => queue.unsent }))
vi.mock('./PropertySwitcher', () => ({ PropertySwitcher: () => null }))
vi.mock('./BackupReminderBanner', () => ({ BackupReminderBanner: () => null }))
vi.mock('./OfflineBanner', () => ({ OfflineBanner: () => null }))
vi.mock('./appUpdate', () => ({ appUpdater: { applyIfIdle: () => undefined } }))
vi.mock('./pageTransitions', () => ({ reportRenderedLocation: () => undefined }))

import { AppShell } from './AppShell'

/** every navigation link on the page: sidebar, top bar and bottom tabs */
function linked(): string[] {
  const router = createMemoryRouter([{ element: <AppShell />, children: [{ path: '/sewa', element: <p>Sewa</p> }] }], { initialEntries: ['/sewa'] })
  render(<RouterProvider router={router} />)
  return [...new Set(screen.getAllByRole('link').map((a) => a.getAttribute('href') ?? ''))].sort()
}

afterEach(() => {
  cleanup()
  ctx.inputOnly = true
  queue.unsent = 0
})

describe('AppShell: "Hanya input"', () => {
  it('shows only Catat, Daftar tunggu and Pengaturan: no Sewa', () => {
    expect(linked()).toEqual(['/catat', '/daftar-tunggu', '/pengaturan'])
    expect(document.querySelector('[data-input-only="true"]')).toBeTruthy()
  })

  // it is there exactly when something was not sent: a small cloud icon says nothing
  it('"Belum terkirim" stands in words on a large button; others keep the icon', () => {
    queue.unsent = 2
    linked()
    const header = [...document.querySelectorAll<HTMLAnchorElement>('header a[href="/belum-terkirim"]')]
    expect(header.map((a) => a.textContent)).toEqual(['Belum terkirim (2)'])
    expect(header[0].className).toContain('min-h-14')
    cleanup()
    ctx.inputOnly = false
    linked()
    expect(document.querySelector('header a[href="/belum-terkirim"]')!.textContent).toBe('2')
  })

  it('keeps the staff menu for a normal staff member', () => {
    ctx.inputOnly = false
    expect(linked()).toEqual(['/catat', '/dashboard', '/kos', '/pengaturan', '/pengeluaran', '/penyewa', '/sewa'])
  })
})

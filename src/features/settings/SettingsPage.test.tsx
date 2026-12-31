// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

const ctx = { inputOnly: true, isLocalMode: false }
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ auth: { signOut: vi.fn() }, session: { user: { id: 'u1', email: 'a@b.c' } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, role: 'staff', inputOnly: ctx.inputOnly, repo: { mode: 'supabase' }, isLocalMode: ctx.isLocalMode }),
}))
// each card is replaced by its name: this test is about which cards the page shows
vi.mock('./KosShortcutCard', () => ({ KosShortcutCard: () => <p>kartu kos</p> }))
vi.mock('./OrganizationCard', () => ({ OrganizationCard: () => <p>kartu organisasi</p> }))
vi.mock('./MembersCard', () => ({ MembersCard: () => <p>kartu anggota</p> }))
vi.mock('./DataCard', () => ({ DataCard: () => <p>kartu data</p> }))
vi.mock('./InstallCard', () => ({ InstallCard: () => <p>kartu pasang</p> }))
vi.mock('./KtpScanCard', () => ({ KtpScanCard: () => <p>kartu scan</p> }))
vi.mock('./ScanCreditCard', () => ({ ScanCreditCard: () => <p>kartu kredit</p> }))
vi.mock('./AuditCard', () => ({ AuditCard: () => <p>kartu riwayat</p> }))
vi.mock('./OutboxCard', () => ({ OutboxCard: () => <p>kartu belum terkirim</p> }))
vi.mock('./RiwayatCatatCard', () => ({ RiwayatCatatCard: () => <p>kartu catat</p> }))
vi.mock('./AboutCard', () => ({ AboutCard: () => <p>kartu akun</p> }))

import { SettingsPage } from './SettingsPage'

const cards = () => screen.getAllByText(/^kartu /).map((el) => el.textContent)

afterEach(() => {
  cleanup()
  ctx.inputOnly = true
})

describe('SettingsPage', () => {
  it('shows a "Hanya input" member only Belum terkirim and the account (with Keluar)', () => {
    render(<SettingsPage />)
    expect(cards()).toEqual(['kartu belum terkirim', 'kartu akun'])
  })

  it('keeps every staff card for a normal staff member', () => {
    ctx.inputOnly = false
    render(<SettingsPage />)
    expect(cards()).toEqual(['kartu kos', 'kartu belum terkirim', 'kartu organisasi', 'kartu anggota', 'kartu data', 'kartu pasang', 'kartu akun'])
  })
})

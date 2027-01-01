// @vitest-environment jsdom
/**
 * SPEC 7.38: the "Pembayaran & biaya" list of a "Hanya input" member, with two kos that each have a room "1": every card
 * says which kos, a booking is marked, and a stay that ended with money still owed has a way in. Invented names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import { SimpleUiProvider } from '../../app/SimpleUiProvider'
import { SimpleUiContext } from '../../components/ui/simpleUi'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import { LeaseDetailPage } from '../leases/LeaseDetailPage'
import { IntakePage } from './IntakePage'

const ORG = 'org-1'
let repo: OrgRepo
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: null } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: true,
    canCorrect: true,
    isLocalMode: true,
    properties: [
      { id: 'P1', org_id: ORG, name: 'Kos Satu' },
      { id: 'P2', org_id: ORG, name: 'Kos Dua' },
    ],
    selectedPropertyId: 'all',
    propertyFilterIds: ['P1', 'P2'],
    financePropertyIds: [],
  }),
}))

const stamp = { org_id: ORG, created_at: '2026-10-01T03:00:00Z', updated_at: '2026-10-01T03:00:00Z' }

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-18T10:00:00+07:00'))
  const db = emptyLocalDb()
  const stay = (id: string, property_id: string, tenant: string, over: Record<string, unknown>) => {
    db.tenants.push({ ...stamp, id: `T-${id}`, property_id, full_name: tenant, phone: null } as never)
    db.leases.push({ ...stamp, id, property_id, room_id: `R-${property_id}`, tenant_id: `T-${id}`, period_type: 'daily', price_per_period: 150_000, deposit_amount: 0, start_date: '2026-10-17', end_date: '2026-10-19', status: 'active', checkout_date: null, notes: null, ...over } as never)
    db.invoices.push({ ...stamp, id: `I-${id}`, property_id, lease_id: id, invoice_number: `INV-${id}`, invoice_type: 'rent', period_type: 'daily', period_start: '2026-10-17', period_end: '2026-10-19', quantity: 3, base_amount: 450_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 450_000, due_date: '2026-10-17', status: 'unpaid', notes: null } as never)
  }
  for (const [id, name] of [['P1', 'Kos Satu'], ['P2', 'Kos Dua']]) {
    db.properties.push({ ...stamp, id, name } as never)
    db.rooms.push({ ...stamp, id: `R-${id}`, property_id: id, name: '1', floor: null, price_daily: 150_000, price_weekly: null, price_monthly: null, status: 'active', notes: null } as never)
  }
  stay('now', 'P1', 'Tamu Sekarang', {})
  stay('booked', 'P1', 'Tamu Pesan', { start_date: '2026-11-05', end_date: '2026-11-07' })
  stay('left', 'P2', 'Tamu Keluar', { status: 'ended', start_date: '2026-09-01', end_date: '2026-09-03', checkout_date: '2026-09-04' })
  stay('settled', 'P2', 'Tamu Lunas', { status: 'ended', start_date: '2026-08-01', end_date: '2026-08-03', checkout_date: '2026-08-04' })
  db.payments.push({ ...stamp, id: 'PAY', property_id: 'P2', invoice_id: 'I-settled', lease_id: 'settled', amount: 450_000, paid_at: '2026-08-01', method: 'cash', kind: 'rent', notes: null } as never)
  repo = bindOrg(new LocalRepo(db, { today: () => '2026-10-18', persist: false }), ORG)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('"Pembayaran & biaya"', () => {
  it('names the kos, marks a booking, and lists a stay that left owing', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/catat?layar=bayar']}>
          <ToastProvider>
            <SimpleUiProvider simple>
              <IntakePage />
            </SimpleUiProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const list = await screen.findByTestId('simple-list-bayar')
    const cards = within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent?.replace(/\u00a0/g, ' '))
    expect(cards).toEqual([
      'Kamar 1 · Kos SatuTamu Sekarangkeluar 20 Okt 2026',
      'Kamar 1 · Kos SatuTamu PesanDipesan, masuk 5 Nov 2026keluar 8 Nov 2026',
      'Kamar 1 · Kos DuaTamu Keluarsudah keluar 4 Sep 2026Belum dibayar Rp 450.000',
    ])
  })
})

describe('one stay, with two kos', () => {
  it('its heading and the check-in sheet name the kos', async () => {
    const router = createMemoryRouter(
      [
        { path: '/sewa/:id', element: <LeaseDetailPage /> },
        { path: '/catat', element: <IntakePage /> },
      ],
      { initialEntries: ['/sewa/left'] },
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <SimpleUiContext.Provider value={{ simple: true, showSaved: vi.fn() }}>
            <RouterProvider router={router} />
          </SimpleUiContext.Provider>
        </ToastProvider>
      </QueryClientProvider>,
    )
    const view = await screen.findByTestId('lease-simple')
    expect(within(view).getByRole('heading', { level: 1 }).textContent).toBe('Kamar 1 · Kos Dua')
    await act(() => router.navigate('/catat'))
    const start = await screen.findByRole('button', { name: 'Check-in baru' })
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(start)
    // P2's room is free today; P1's is lived in
    fireEvent.click(await screen.findByRole('button', { name: 'Kamar 1 · Kos Dua' }))
    expect(await screen.findByRole('heading', { name: 'Check-in baru · Kamar 1 · Kos Dua' })).toBeTruthy()
  })
})

describe('what a chat message leaves unclear', () => {
  it('never sends her to the "halaman sewa"', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/catat']}>
          <ToastProvider>
            <SimpleUiProvider simple>
              <IntakePage />
            </SimpleUiProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(await screen.findByRole('textbox', { name: 'Pesan' }), { target: { value: 'check in kamar 1 Tamu Baru 2 hari belum bayar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim pesan' }))
    const list = await screen.findByRole('list', { name: 'Yang belum jelas' }, { timeout: 3000 })
    expect(list.textContent).toContain('Disebut belum dibayar')
    expect(list.textContent).not.toContain('halaman sewa')
  })
})

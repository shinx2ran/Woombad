// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import { addDaysISO } from '../../domain/period'
import { todayISO } from '../../lib/format'
import { IntakePage } from './IntakePage'

// Catat: the check-out card opens the lease with its Checkout sheet (/sewa/<id>?action=checkout). Invented names.
const ORG = 'org-1'
let repo: OrgRepo
// one person per test: the chat of one is not the next one's
const person = vi.hoisted(() => ({ id: 'u1' }))

vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: person.id, email: 'penjaga@contoh.id' } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: false,
    canCorrect: false,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: ['P1'],
  }),
}))

beforeEach(async () => {
  person.id = `u${Math.random()}`
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await repo.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await repo.insert('rooms', { id: 'R1', property_id: 'P1', name: 'D2', floor: null, price_daily: 200_000, price_weekly: null, price_monthly: null, status: 'active', notes: null } as never)
  await repo.insert('tenants', { id: 'T1', property_id: 'P1', full_name: 'Imran', phone: null } as never)
  await repo.insert('leases', {
    id: 'L1',
    property_id: 'P1',
    room_id: 'R1',
    tenant_id: 'T1',
    period_type: 'monthly',
    price_per_period: 1_500_000,
    deposit_amount: 0,
    start_date: '2026-01-01',
    end_date: '2099-12-31',
    status: 'active',
    checkout_date: null,
    notes: null,
  })
})
afterEach(cleanup)

function Where() {
  const { pathname, search } = useLocation()
  return <p data-testid="where">{pathname + search}</p>
}

describe('Catat: "Buka sewa untuk check-out"', () => {
  // the sheet starts on giving the whole deposit back: it must know that the message says otherwise
  it('"deposit belum dikembalikan" goes along', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/catat']}>
          <ToastProvider>
            <Routes>
              <Route path="/catat" element={<IntakePage />} />
              <Route path="/sewa/:id" element={<Where />} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(await screen.findByRole('textbox', { name: 'Pesan' }), { target: { value: 'check out kamar D2, deposit belum dikembalikan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka sewa untuk check-out' }))
    expect(screen.getByTestId('where').textContent).toBe('/sewa/L1?action=checkout&deposit=belum')
  })

  it('opens the lease with the check-out sheet asked for', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/catat']}>
          <ToastProvider>
            <Routes>
              <Route path="/catat" element={<IntakePage />} />
              <Route path="/sewa/:id" element={<Where />} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(await screen.findByRole('textbox', { name: 'Pesan' }), { target: { value: 'check out kamar D2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka sewa untuk check-out' }))
    expect(screen.getByTestId('where').textContent).toBe('/sewa/L1?action=checkout')
  })

  it('a day said in the message goes along', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/catat']}>
          <ToastProvider>
            <Routes>
              <Route path="/catat" element={<IntakePage />} />
              <Route path="/sewa/:id" element={<Where />} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(await screen.findByRole('textbox', { name: 'Pesan' }), { target: { value: 'check out kamar D2 kemarin' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Buka sewa untuk check-out' }))
    expect((await screen.findByTestId('where')).textContent).toBe(`/sewa/L1?action=checkout&tanggal=${addDaysISO(todayISO(), -1)}`)
  })
})

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { Lease } from '../../types/db'
import { SimpleLeaseView } from './SimpleLeaseView'

// SPEC 7.38.1: only the buttons that apply. Invented people.
const lease = (start_date: string): Lease =>
  ({ id: 'L1', org_id: 'o', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 150_000, deposit_amount: 0, start_date, end_date: '2026-11-07', status: 'active', checkout_date: null, notes: null, created_at: '2026-10-20T00:00:00Z', updated_at: '2026-10-20T00:00:00Z' }) as Lease

function show(start: string, today: string) {
  vi.setSystemTime(new Date(`${today}T10:00:00+07:00`))
  render(
    <MemoryRouter>
      <SimpleLeaseView lease={lease(start)} roomName="A1" tenantName="Tamu Contoh" owed={0} depositHeld={0} addons={[]} onPay={null} onPayNext={null} onCharge={null} onCheckout={() => {}} onCorrect={() => {}} onEditPayments={null} />
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SimpleLeaseView', () => {
  // its check-out sheet refuses every day up to the start: a dead end
  it('a booked stay that has not begun says so and offers no check-out', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    show('2026-11-05', '2026-10-22')
    expect(screen.getByTestId('lease-reserved').textContent).toBe('Dipesan, mulai Kamis 5 Nov 2026. Penyewa belum masuk.')
    expect(screen.queryByRole('button', { name: 'Check-out penyewa' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Ubah check-in' })).toBeTruthy()
  })

  it('from the first day on the check-out is there', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    show('2026-11-05', '2026-11-05')
    expect(screen.queryByTestId('lease-reserved')).toBeNull()
    expect(screen.getByRole('button', { name: 'Check-out penyewa' })).toBeTruthy()
  })
})

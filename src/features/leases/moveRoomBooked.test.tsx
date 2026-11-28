// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import type { Lease, Room } from '../../types/db'
import { MoveRoomModal } from './LifecycleModals'
import type { LeaseActions } from './useLeaseActions'

// SPEC 7.32 (the owner's case, 28 Nov 2026): David, weekly in B3 with check-out 3 Dec, moves into D10, which is empty
// now and booked from 10 Dec. The dialog used to list D10 as "Dipesan" and refused it.
const room = (id: string, name: string): Room =>
  ({ id, org_id: 'o', property_id: 'P1', name, floor: '1', price_daily: 180_000, price_weekly: 850_000, price_monthly: 1_800_000, status: 'active', notes: null }) as Room
const base = { org_id: 'o', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', property_id: 'P1', deposit_amount: 0, status: 'active', checkout_date: null, notes: null }
const david = { ...base, id: 'DAVID', room_id: 'B3', tenant_id: 'T1', period_type: 'weekly', price_per_period: 850_000, start_date: '2026-11-26', end_date: '2026-12-02' } as Lease
const yosaphat = { ...base, id: 'YOS', room_id: 'D10', tenant_id: 'T2', period_type: 'monthly', price_per_period: 2_000_000, start_date: '2026-12-10', end_date: '2027-01-09' } as Lease
const early = { ...base, id: 'EARLY', room_id: 'C1', tenant_id: 'T3', period_type: 'daily', price_per_period: 180_000, start_date: '2026-12-01', end_date: '2026-12-01' } as Lease
const living = { ...base, id: 'LIVING', room_id: 'D2', tenant_id: 'T4', period_type: 'monthly', price_per_period: 1_700_000, start_date: '2026-11-18', end_date: '2026-12-17' } as Lease
const rooms = [room('B3', 'B3'), room('C1', 'C1'), room('D1', 'D1'), room('D2', 'D2'), room('D10', 'D10')]

function open(onChangeType?: () => void) {
  const moveRoom = vi.fn(async () => undefined)
  render(
    <MemoryRouter>
      <ToastProvider>
        <MoveRoomModal
          open
          onClose={() => {}}
          lease={david}
          rooms={rooms}
          leases={[david, yosaphat, early, living]}
          currentRoom={rooms[0]}
          actions={{ canEditLeaseTerms: true, moveRoom } as unknown as LeaseActions}
          onChangeType={onChangeType}
        />
      </ToastProvider>
    </MemoryRouter>,
  )
  return moveRoom
}

const option = (text: string) => screen.getByRole('option', { name: text }) as HTMLOptionElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 28, 17, 21, 0))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Pindah kamar into a room booked for later (SPEC 7.32)', () => {
  it('lists the room as free until the booked guest arrives, and the others with their reason', () => {
    open()
    expect(option('D10 (Lt. 1) · Kosong s/d 10 Des').disabled).toBe(false)
    expect(option('D1 (Lt. 1) · Kosong').disabled).toBe(false)
    // booked from 1 Dec, a night David still holds
    expect(option('C1 (Lt. 1) · Dipesan mulai 1 Des').disabled).toBe(true)
    expect(option('D2 (Lt. 1) · Terisi').disabled).toBe(true)
    expect(screen.getByText('Hanya kamar kosong yang bisa dipilih. Kamar yang dipesan untuk nanti tetap bisa dipakai sampai tamunya datang.')).toBeTruthy()
  })

  it('picking it says until when, and Pindahkan saves the move at the same weekly price', () => {
    const moveRoom = open()
    expect(screen.queryByTestId('move-booking-note')).toBeNull()
    fireEvent.change(screen.getByLabelText(/Kamar tujuan/), { target: { value: 'D10' } })
    expect(screen.getByTestId('move-booking-note').textContent).toBe(
      'Kamar D10 dipesan mulai 10 Des 2026: sewa ini bisa di sini sampai check-out paling lambat 10 Des. Perpanjangan atau tagihan yang melewati tanggal itu ditolak.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Pindahkan' }))
    expect(moveRoom).toHaveBeenCalledWith(david, rooms[0], rooms[4], null, '2026-11-28')
  })

  it('a room without a booking shows no note; a move dated after the booked guest arrives finds the room taken', () => {
    open()
    fireEvent.change(screen.getByLabelText(/Kamar tujuan/), { target: { value: 'D1' } })
    expect(screen.queryByTestId('move-booking-note')).toBeNull()
    fireEvent.change(screen.getByLabelText(/Tanggal pindah/), { target: { value: '2026-12-10' } })
    expect(option('D10 (Lt. 1) · Terisi').disabled).toBe(true)
  })

  it('a Rencana keluar past the booking keeps the room refused, and the dialog says why', () => {
    cleanup()
    const planning = { ...david, period_type: 'monthly', planned_checkout_date: '2026-12-20' } as Lease
    render(
      <MemoryRouter>
        <ToastProvider>
          <MoveRoomModal open onClose={() => {}} lease={planning} rooms={rooms} leases={[planning, yosaphat]} currentRoom={rooms[0]} actions={{ canEditLeaseTerms: true, moveRoom: vi.fn() } as unknown as LeaseActions} />
        </ToastProvider>
      </MemoryRouter>,
    )
    expect(option('D10 (Lt. 1) · Dipesan mulai 10 Des').disabled).toBe(true)
    expect(screen.getByTestId('move-plan-note').textContent).toBe(
      'Sewa ini punya Rencana keluar 20 Des 2026, jadi kamar yang dipesan sebelum tanggal itu tidak bisa dipilih. Ubah atau batalkan Rencana keluar dulu bila penyewa memang keluar lebih awal.',
    )
  })

  it('without a plan in the way there is no plan note', () => {
    open()
    expect(screen.queryByTestId('move-plan-note')).toBeNull()
  })

  it('another kind of stay keeps its own rule: the room is offered, the note is left to Sewa baru', () => {
    open(() => {})
    fireEvent.click(screen.getByRole('radio', { name: 'Harian' }))
    fireEvent.change(screen.getByLabelText(/Kamar tujuan/), { target: { value: 'D10' } })
    expect(option('D10 (Lt. 1) · Kosong s/d 10 Des').disabled).toBe(false)
    expect(screen.queryByTestId('move-booking-note')).toBeNull()
  })
})

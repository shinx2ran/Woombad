import { describe, expect, it } from 'vitest'
import type { IntakeCheckIn, IntakeExpense } from '../../domain/intake'
import type { Lease, Room } from '../../types/db'
import type { RoomDisplayState } from '../properties/roomUtils'
import { activeLeaseInRoom, checkInInitial, expenseInitial, extraReminder, namesDiffer, roomsNamed, roomStatusText, roomTakenText, sharedText } from './intakeModel'

const checkin: IntakeCheckIn = {
  kind: 'checkin',
  room: 'A3',
  tenant_name: 'Tamu Contoh',
  start_date: '2026-12-28',
  period_type: 'daily',
  quantity: 2,
  rent_total: 300_000,
  paid_amount: null,
  deposit: 200_000,
  method: 'cash',
  extras: [],
}

describe('checkInInitial', () => {
  it('fills every field the message gives; the rent is the total as written', () => {
    const initial = checkInInitial(checkin)
    expect(initial).toMatchObject({ name: 'Tamu Contoh', startDate: '2026-12-28', kind: 'daily', quantity: 2, total: 300_000, deposit: 200_000, method: 'cash' })
    expect(initial.note).toContain('periksa semua isian')
  })

  it('takes the rent as the total also when it does not split over the nights, or the number is not said', () => {
    expect(checkInInitial({ ...checkin, quantity: 7, rent_total: 950_000 })).toMatchObject({ quantity: 7, total: 950_000 })
    expect(checkInInitial({ ...checkin, quantity: null }).total).toBe(300_000)
  })

  it('leaves out what the message does not give, so the form keeps its own defaults', () => {
    const initial = checkInInitial({
      ...checkin,
      tenant_name: null,
      start_date: null,
      period_type: null,
      quantity: null,
      rent_total: null,
      deposit: null,
      method: null,
    })
    expect(Object.keys(initial)).toEqual(['note'])
    expect(initial.note).toContain('mengikuti tarif kamar')
  })

  it('passes a part payment, an unpaid deposit and the warnings on to the form', () => {
    expect(checkInInitial({ ...checkin, paid_amount: 0, deposit_unpaid: true, warnings: ['Disebut belum dibayar'] }, ['Disebut belum dibayar', 'Baris lain'])).toMatchObject({
      total: 300_000,
      paidAmount: 0,
      deposit: 200_000,
      depositNow: false,
      warnings: ['Disebut belum dibayar', 'Baris lain'],
    })
    const paid = checkInInitial(checkin)
    expect(paid.paidAmount).toBeUndefined()
    expect(paid.depositNow).toBeUndefined()
    expect(paid.warnings).toBeUndefined()
  })

  it('never adds extras to the rent', () => {
    expect(checkInInitial({ ...checkin, extras: [{ name: 'extra bed', amount: 100_000 }] }).total).toBe(300_000)
    expect(extraReminder({ name: 'extra bed', amount: 100_000 })).toBe(
      'Biaya tambahan belum tercatat: extra bed Rp 100.000. Setelah check-in, buka sewa itu lalu pilih Biaya tambahan.',
    )
    expect(extraReminder({ name: 'extra bed', amount: 100_000 }, true)).toContain('tekan “Pembayaran & biaya” di layar awal, pilih kamarnya, lalu “Tambah biaya”.')
  })
})

describe('expenseInitial', () => {
  const expense: IntakeExpense = { kind: 'expense', date: '2026-12-30', amount: 75_000, description: 'Beli sabun', method: 'cash' }

  it('maps date, amount and description; the kos is left to the form', () => {
    expect(expenseInitial(expense, '2026-12-31')).toEqual({
      expense_date: '2026-12-30',
      property_id: null,
      lease_id: null,
      category: 'other',
      amount: 75_000,
      description: 'Beli sabun',
      vendor: null,
      receipt_path: null,
    })
  })

  it('uses today and empty fields for what is missing', () => {
    expect(expenseInitial({ ...expense, date: null, amount: null, description: null }, '2026-12-31')).toMatchObject({
      expense_date: '2026-12-31',
      amount: 0,
      description: '',
    })
  })
})

const room = (id: string, name: string, property_id: string) => ({ id, name, property_id }) as Room
const lease = (id: string, start_date: string, over: Partial<Lease> = {}) =>
  ({ id, room_id: 'r1', start_date, end_date: '2027-01-31', status: 'active', checkout_date: null, ...over }) as Lease

describe('rooms and leases', () => {
  it('gives every room of that name (two kos), or none', () => {
    const rooms = [room('r1', 'A1', 'p1'), room('r2', 'A1', 'p2'), room('r3', 'A2', 'p1')]
    expect(roomsNamed(rooms, 'A1').map((r) => r.id)).toEqual(['r1', 'r2'])
    expect(roomsNamed(rooms, 'Z9')).toEqual([])
    expect(roomsNamed(rooms, null)).toEqual([])
  })

  it('finds the lease holding the room today: not a booking, an ended or cancelled one; the earlier of two', () => {
    const leases = [
      lease('booked', '2027-02-01'),
      lease('ended', '2026-10-01', { status: 'ended', checkout_date: '2027-03-01' }),
      lease('cancelled', '2026-10-01', { status: 'cancelled' }),
      lease('later', '2026-12-30'),
      lease('first', '2026-11-01', { end_date: '2026-11-30' }),
    ]
    expect(activeLeaseInRoom(leases, 'r1', '2026-12-31')?.id).toBe('first')
    expect(activeLeaseInRoom(leases, 'r2', '2026-12-31')).toBeNull()
  })

  it('compares the written name with the tenant on the lease', () => {
    expect(namesDiffer('Budi', 'Budi Santoso')).toBe(false)
    expect(namesDiffer('Siti', 'Budi Santoso')).toBe(true)
    expect(namesDiffer(null, 'Budi Santoso')).toBe(false)
  })

  it('writes the room line: Terisi with the check-out day, booked, under repair, or Kosong', () => {
    const state = (over: Partial<RoomDisplayState>) =>
      ({ kind: 'vacant', occupancy: null, lease: null, tenant: null, paidThrough: null, outstanding: 0, startDate: null, ...over }) as RoomDisplayState
    const tenant = { full_name: 'Tamu Contoh' } as RoomDisplayState['tenant']
    const occupied = state({ kind: 'occupied', occupancy: 'occupied', tenant, lease: lease('l', '2026-12-30', { end_date: '2027-01-04' }) })
    expect(roomStatusText(occupied)).toBe('Terisi: Tamu Contoh, sampai 5 Jan 2027')
    expect(roomTakenText(occupied)).toBe('terisi: Tamu Contoh, sampai 5 Jan 2027')
    const reserved = state({ kind: 'reserved', occupancy: 'reserved', tenant, startDate: '2027-01-10' })
    expect(roomStatusText(reserved)).toBe('Kosong, dipesan Tamu Contoh mulai 10 Jan 2027')
    expect(roomTakenText(reserved)).toBeNull()
    expect(roomStatusText(state({ kind: 'maintenance' }))).toBe('Perbaikan')
    expect(roomTakenText(state({ kind: 'maintenance' }))).toBe('sedang perbaikan')
    expect(roomStatusText(state({}))).toBe('Kosong')
  })
})

describe('sharedText (share_target)', () => {
  const shared = (query: string) => sharedText(new URLSearchParams(query))

  it('is null without any of the three', () => {
    expect(shared('new=1')).toBeNull()
  })

  it('takes the text with its lines, adds a url not already in it, and uses the title only without text', () => {
    expect(shared('title=WhatsApp&text=check+in%0Akamar+a3')).toBe('check in\nkamar a3')
    expect(shared('text=lihat&url=https%3A%2F%2Fcontoh.test')).toBe('lihat\nhttps://contoh.test')
    expect(shared('text=lihat+https%3A%2F%2Fcontoh.test&url=https%3A%2F%2Fcontoh.test')).toBe('lihat https://contoh.test')
    expect(shared('title=Judul')).toBe('Judul')
    expect(shared('text=')).toBe('')
  })
})

import { describe, expect, it } from 'vitest'
import { filterStays, stayRows, type StayListKind } from './simpleStays'

// SPEC 7.38, the three lists of the "Hanya input" first screen. Today is 28 Nov 2026.
const rooms = [
  { id: 'R1', name: 'A1' },
  { id: 'R2', name: 'A2' },
]
const tenants = new Map([['T1', { full_name: 'Tamu Contoh' }]])
const lease = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  room_id: 'R1',
  tenant_id: 'T1',
  status: 'active' as 'active' | 'ended' | 'cancelled',
  start_date: '2026-11-20',
  end_date: '2026-11-29',
  checkout_date: null as string | null,
  created_at: '2026-11-20T00:00:00Z',
  ...over,
})

const leases = [
  lease('now-a2', { room_id: 'R2', start_date: '2026-11-25' }),
  lease('now-a1'),
  lease('booked', { start_date: '2026-12-01', end_date: '2026-12-03' }),
  lease('left-14', { status: 'ended', start_date: '2026-11-10', end_date: '2026-11-13', checkout_date: '2026-11-14' }),
  lease('left-15', { status: 'ended', start_date: '2026-11-09', end_date: '2026-11-12', checkout_date: '2026-11-13' }),
  lease('cancelled', { status: 'cancelled' }),
  lease('other-kos', { room_id: 'RX' }),
]
const ids = (kind: StayListKind) => stayRows(kind, leases, rooms, tenants, '2026-11-28').map((r) => r.lease.id)

describe('stayRows', () => {
  it('"Check-out": the rooms lived in today, in room order', () => {
    expect(ids('keluar')).toEqual(['now-a1', 'now-a2'])
  })

  it('"Ubah check-in": active ones and those checked out within 14 days, newest check-in first', () => {
    expect(ids('ubah')).toEqual(['booked', 'now-a2', 'now-a1', 'left-14'])
  })

  it('"Pembayaran & biaya": every stay that runs, a booking too, in room order; nobody who left', () => {
    expect(ids('bayar')).toEqual(['now-a1', 'booked', 'now-a2'])
  })

  // SPEC 7.38: cash paid on the way out, after the check-out was saved, must still have a way in
  it('"Pembayaran & biaya": a stay that ended and still owes, after the running ones, however long ago; nothing of a paid or cancelled one', () => {
    const owed = new Map([
      ['left-15', 150_000],
      ['cancelled', 150_000],
    ])
    const rows = stayRows('bayar', leases, rooms, tenants, '2026-11-28', owed)
    expect(rows.map((r) => [r.lease.id, r.owed])).toEqual([
      ['now-a1', 0],
      ['booked', 0],
      ['now-a2', 0],
      ['left-15', 150_000],
    ])
    expect(rows.at(-1)?.lastNight).toBe('2026-11-12')
    // the other two lists do not change with what is owed
    expect(stayRows('keluar', leases, rooms, tenants, '2026-11-28', owed).map((r) => r.lease.id)).toEqual(['now-a1', 'now-a2'])
  })

  it('shows the last night of a finished stay', () => {
    expect(stayRows('ubah', leases, rooms, tenants, '2026-11-28').at(-1)?.lastNight).toBe('2026-11-13')
  })

  it('searches the room and the name', () => {
    const rows = stayRows('keluar', leases, rooms, tenants, '2026-11-28')
    expect(filterStays(rows, ' a2 ').map((r) => r.lease.id)).toEqual(['now-a2'])
    expect(filterStays(rows, 'contoh')).toHaveLength(2)
    expect(filterStays(rows, 'zzz')).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { filterStays, stayRows } from './simpleStays'

// SPEC 7.38, the two lists of the "Hanya input" first screen. Today is 28 Nov 2026.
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
const ids = (kind: 'keluar' | 'ubah') => stayRows(kind, leases, rooms, tenants, '2026-11-28').map((r) => r.lease.id)

describe('stayRows', () => {
  it('"Check-out": the rooms lived in today, in room order', () => {
    expect(ids('keluar')).toEqual(['now-a1', 'now-a2'])
  })

  it('"Ubah check-in": active ones and those checked out within 14 days, newest check-in first', () => {
    expect(ids('ubah')).toEqual(['booked', 'now-a2', 'now-a1', 'left-14'])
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

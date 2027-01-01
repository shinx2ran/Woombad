/** Which stays the two lists of the "Hanya input" first screen show (SPEC 7.38). Pure. */
import { addDaysISO } from '../../domain/period'
import { checkoutISO, lastNightISO } from '../../lib/format'

export type StayListKind = 'keluar' | 'ubah'

/** how long after its check-out a finished stay can still be picked for a correction */
export const CORRECTABLE_DAYS = 14

interface StayLease {
  id: string
  room_id: string
  tenant_id: string
  status: 'active' | 'ended' | 'cancelled'
  start_date: string
  end_date: string
  checkout_date: string | null
  created_at: string
}

export interface StayRow<L, R, T> {
  lease: L
  room: R
  tenant: T | undefined
  /** the last night of the stay: an ended one ends the night before its check-out */
  lastNight: string
}

/**
 * 'keluar': the rooms lived in today (active stays that have started), in the order of `rooms`.
 * 'ubah': active stays (booked ones too) and stays checked out within the last 14 days, newest check-in first.
 * `rooms` are the rooms of the kos shown, already sorted.
 */
export function stayRows<L extends StayLease, R extends { id: string }, T>(
  kind: StayListKind,
  leases: readonly L[],
  rooms: readonly R[],
  tenantById: ReadonlyMap<string, T>,
  today: string,
): StayRow<L, R, T>[] {
  const order = new Map(rooms.map((r, i) => [r.id, i]))
  const roomById = new Map(rooms.map((r) => [r.id, r]))
  const since = addDaysISO(today, -CORRECTABLE_DAYS)
  const checkoutOf = (l: L) => (l.status === 'ended' && l.checkout_date ? l.checkout_date : checkoutISO(l.end_date))
  return leases
    .filter((l) => {
      if (!roomById.has(l.room_id)) return false
      if (kind === 'keluar') return l.status === 'active' && l.start_date <= today
      return l.status === 'active' || (l.status === 'ended' && checkoutOf(l) >= since)
    })
    .sort((a, b) =>
      kind === 'keluar' ? order.get(a.room_id)! - order.get(b.room_id)! : b.start_date.localeCompare(a.start_date) || b.created_at.localeCompare(a.created_at),
    )
    .map((lease) => ({
      lease,
      room: roomById.get(lease.room_id)!,
      tenant: tenantById.get(lease.tenant_id),
      lastNight: lease.status === 'ended' && lease.checkout_date ? lastNightISO(lease.checkout_date) : lease.end_date,
    }))
}

export function filterStays<L, R extends { name: string }, T extends { full_name: string }>(rows: StayRow<L, R, T>[], search: string): StayRow<L, R, T>[] {
  const term = search.trim().toLowerCase()
  if (!term) return rows
  return rows.filter((r) => r.room.name.toLowerCase().includes(term) || (r.tenant?.full_name.toLowerCase().includes(term) ?? false))
}

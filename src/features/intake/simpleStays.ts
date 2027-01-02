/** Which stays the three lists of the "Hanya input" first screen show (SPEC 7.38). Pure. */
import { addDaysISO } from '../../domain/period'
import { checkoutISO, lastNightISO } from '../../lib/format'

export type StayListKind = 'keluar' | 'ubah' | 'bayar'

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
  /** 'bayar': what an ended stay still owes; 0 for a running one, whose amount its own page says */
  owed?: number
}

/**
 * 'keluar': the rooms lived in today (active stays that have started), in the order of `rooms`.
 * 'bayar': every active stay (a booking that pays ahead too) in the order of `rooms`, then the ended stays that still owe
 * something (`owedByLease`), however long ago: money paid on the way out, after the check-out, must have a way in.
 * 'ubah': active stays (booked ones too) and stays checked out within the last 14 days, newest check-in first.
 * `rooms` are the rooms of the kos shown, already sorted.
 */
export function stayRows<L extends StayLease, R extends { id: string }, T>(
  kind: StayListKind,
  leases: readonly L[],
  rooms: readonly R[],
  tenantById: ReadonlyMap<string, T>,
  today: string,
  owedByLease: ReadonlyMap<string, number> = new Map(),
): StayRow<L, R, T>[] {
  const order = new Map(rooms.map((r, i) => [r.id, i]))
  const roomById = new Map(rooms.map((r) => [r.id, r]))
  const since = addDaysISO(today, -CORRECTABLE_DAYS)
  const checkoutOf = (l: L) => (l.status === 'ended' && l.checkout_date ? l.checkout_date : checkoutISO(l.end_date))
  const debtOf = (l: L) => (kind === 'bayar' && l.status === 'ended' ? (owedByLease.get(l.id) ?? 0) : 0)
  return leases
    .filter((l) => {
      if (!roomById.has(l.room_id)) return false
      if (kind === 'keluar') return l.status === 'active' && l.start_date <= today
      if (kind === 'bayar') return l.status === 'active' || debtOf(l) > 0
      return l.status === 'active' || (l.status === 'ended' && checkoutOf(l) >= since)
    })
    .sort((a, b) =>
      kind !== 'ubah'
        ? Number(debtOf(a) > 0) - Number(debtOf(b) > 0) || order.get(a.room_id)! - order.get(b.room_id)! || a.start_date.localeCompare(b.start_date)
        : b.start_date.localeCompare(a.start_date) || b.created_at.localeCompare(a.created_at),
    )
    .map((lease) => ({
      lease,
      room: roomById.get(lease.room_id)!,
      tenant: tenantById.get(lease.tenant_id),
      lastNight: lease.status === 'ended' && lease.checkout_date ? lastNightISO(lease.checkout_date) : lease.end_date,
      owed: debtOf(lease),
    }))
}

export function filterStays<L, R extends { name: string }, T extends { full_name: string }>(rows: StayRow<L, R, T>[], search: string): StayRow<L, R, T>[] {
  const term = search.trim().toLowerCase()
  if (!term) return rows
  return rows.filter((r) => r.room.name.toLowerCase().includes(term) || (r.tenant?.full_name.toLowerCase().includes(term) ?? false))
}

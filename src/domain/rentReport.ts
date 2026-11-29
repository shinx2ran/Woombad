/**
 * Which kind of stay and which room earns the most (Laporan, SPEC 7.33.9). Pure functions; the cards only render them.
 *
 * Pendapatan sewa here is EXACTLY `summarizeFinance().rentRevenue`: payments of kind 'rent' by `paid_at` in the range
 * and the property filter, any method (potong jaminan included), a payment on a biaya tambahan left out
 * (`paymentIsForCharge`), rent refunds NOT subtracted. So the per-type total and the per-room total equal the
 * 'Sewa' figure of the Pendapatan card for the same range (`rentRevenue`), and the tables never show another number.
 *
 * - Jenis sewa of a payment = its invoice's `period_type`, or the lease's when the invoice has none (or the payment has
 *   no invoice). A payment with neither stays in `unclassified` so nothing falls out of the total.
 * - Room of a payment = the lease's CURRENT room (a lease that moved is counted in its last room). A payment without a
 *   known lease, or whose room is not among the rooms given, stays in `unassigned`.
 * - Occupied nights of a room = the nights in [range.start, min(range.end, today)] on which some lease is in the room,
 *   by the rule of `isLeaseActiveOn` / `leaseOccupiedUntil` (an active lease has no upper bound; an ended one runs until
 *   the day before checkout_date, or end_date; cancelled never). Done with interval math: leases of a room are clipped
 *   to the window and merged, so a night shared by two leases is counted once.
 */
import type { Invoice, Lease, Payment, PeriodType, Room } from '../types/db'
import { PERIOD_TYPES } from '../types/db'
import { paymentIsForCharge } from './billing'
import { matchesProperty } from './finance'
import { compareRoomNames, leaseOccupiedUntil } from './occupancy'
import type { DateRange } from './period'
import { addDaysISO, daysBetween, inRange } from './period'

const day = (iso: string): string => iso.slice(0, 10)

/** Payments that make up Pendapatan sewa for the range: the same set `summarizeFinance` sums into `rentRevenue`. */
export function rentPaymentsInRange(payments: readonly Payment[], invoices: readonly Invoice[], range: DateRange, propertyIds?: string[]): Payment[] {
  const invoiceById = new Map(invoices.map((inv) => [inv.id, inv]))
  return payments.filter((p) => p.kind === 'rent' && inRange(p.paid_at, range) && matchesProperty(p.property_id, propertyIds) && !paymentIsForCharge(p, invoiceById))
}

/** Jenis sewa of a payment: the invoice's period_type, else the lease's (the payment's lease, else the invoice's), else null. */
export function paymentPeriodType(
  payment: Pick<Payment, 'invoice_id' | 'lease_id'>,
  invoiceById: ReadonlyMap<string, Pick<Invoice, 'period_type' | 'lease_id'>>,
  leaseById: ReadonlyMap<string, Pick<Lease, 'period_type'>>,
): PeriodType | null {
  const invoice = payment.invoice_id === null ? undefined : invoiceById.get(payment.invoice_id)
  if (invoice?.period_type) return invoice.period_type
  const leaseId = payment.lease_id ?? invoice?.lease_id ?? null
  return leaseId === null ? null : (leaseById.get(leaseId)?.period_type ?? null)
}

// ---------- per jenis sewa ----------

export interface RentByTypeRow {
  type: PeriodType
  amount: number
  payments: number
  /** share of the total, 0..1; null when the total is 0 */
  share: number | null
}

export interface RentByType {
  /** Harian, Mingguan, Bulanan, always all three, in that order */
  rows: RentByTypeRow[]
  /** rent of payments whose jenis cannot be told (no invoice period type and no known lease); 0 in practice */
  unclassified: { amount: number; payments: number }
  /** all rows + unclassified = `summarizeFinance().rentRevenue` */
  total: number
  paymentCount: number
}

export function rentIncomeByType(
  payments: readonly Payment[],
  invoices: readonly Invoice[],
  leases: readonly Lease[],
  range: DateRange,
  propertyIds?: string[],
): RentByType {
  const invoiceById = new Map(invoices.map((inv) => [inv.id, inv]))
  const leaseById = new Map(leases.map((l) => [l.id, l]))
  const sums = new Map<PeriodType, { amount: number; payments: number }>(PERIOD_TYPES.map((t) => [t, { amount: 0, payments: 0 }]))
  const unclassified = { amount: 0, payments: 0 }
  let total = 0
  let paymentCount = 0
  for (const p of rentPaymentsInRange(payments, invoices, range, propertyIds)) {
    const type = paymentPeriodType(p, invoiceById, leaseById)
    const bucket = type === null ? unclassified : sums.get(type)!
    bucket.amount += p.amount
    bucket.payments += 1
    total += p.amount
    paymentCount += 1
  }
  return {
    rows: PERIOD_TYPES.map((type) => {
      const s = sums.get(type)!
      return { type, amount: s.amount, payments: s.payments, share: total > 0 ? s.amount / total : null }
    }),
    unclassified,
    total,
    paymentCount,
  }
}

// ---------- occupied nights ----------

/** Number of nights in [window.start, window.end] covered by the union of the intervals ([from, to] inclusive, ISO dates). */
export function mergedNightCount(intervals: ReadonlyArray<{ from: string; to: string }>, window: DateRange): number {
  const clipped = intervals
    .map((i) => ({ from: i.from > window.start ? i.from : window.start, to: i.to < window.end ? i.to : window.end }))
    .filter((i) => i.from <= i.to)
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  let nights = 0
  let curFrom = ''
  let curTo = ''
  for (const i of clipped) {
    if (curFrom === '') {
      curFrom = i.from
      curTo = i.to
    } else if (i.from <= addDaysISO(curTo, 1)) {
      // overlapping or touching: extend, so a night is never counted twice
      if (i.to > curTo) curTo = i.to
    } else {
      nights += daysBetween(curFrom, curTo) + 1
      curFrom = i.from
      curTo = i.to
    }
  }
  if (curFrom !== '') nights += daysBetween(curFrom, curTo) + 1
  return nights
}

/** Window of the nights that count: [range.start, min(range.end, today)], or null when it is empty (the range is in the future). */
export function elapsedWindow(range: DateRange, todayISO: string): DateRange | null {
  const end = range.end < day(todayISO) ? range.end : day(todayISO)
  return range.start <= end ? { start: range.start, end } : null
}

/** Nights of one room inside the elapsed window on which some lease is in the room (`isLeaseActiveOn`'s rule). */
export function occupiedNights(leases: readonly Lease[], roomId: string, range: DateRange, todayISO: string): number {
  const window = elapsedWindow(range, todayISO)
  if (window === null) return 0
  const intervals: { from: string; to: string }[] = []
  for (const lease of leases) {
    if (lease.room_id !== roomId || lease.status === 'cancelled') continue
    // an active lease has no upper bound: the window's end caps it
    intervals.push({ from: day(lease.start_date), to: leaseOccupiedUntil(lease) ?? window.end })
  }
  return mergedNightCount(intervals, window)
}

// ---------- per kamar ----------

export interface RentByRoomRow {
  room: Room
  amount: number
  payments: number
  /** nights occupied inside [range.start, min(range.end, today)] */
  nights: number
  /** nights in that window (the same for every room) */
  windowNights: number
  /** nights / windowNights; null when the window is empty or the room is in maintenance (not rentable, like roomOccupancy) */
  occupancy: number | null
  /** amount / nights, rounded to whole Rupiah; null when the room had no night */
  perNight: number | null
}

export interface RentByRoom {
  /** one row per room given, highest income first; rooms without income stay at the bottom, in natural name order */
  rows: RentByRoomRow[]
  /** rent of payments with no known lease, or a lease whose room is not among the rooms given */
  unassigned: { amount: number; payments: number }
  /** the nights that count, [range.start, min(range.end, today)]; null when the range has not started (also when there are no rooms) */
  window: DateRange | null
  windowNights: number
  /** true when the range runs past today, so the window stops at today instead of at range.end */
  untilToday: boolean
  /** all rows + unassigned = `summarizeFinance().rentRevenue` */
  total: number
}

export function rentIncomeByRoom(
  payments: readonly Payment[],
  invoices: readonly Invoice[],
  leases: readonly Lease[],
  rooms: readonly Room[],
  range: DateRange,
  todayISO: string,
  propertyIds?: string[],
): RentByRoom {
  const invoiceById = new Map(invoices.map((inv) => [inv.id, inv]))
  const leaseById = new Map(leases.map((l) => [l.id, l]))
  const income = new Map<string, { amount: number; payments: number }>()
  const unassigned = { amount: 0, payments: 0 }
  const roomIds = new Set(rooms.map((r) => r.id))
  let total = 0
  for (const p of rentPaymentsInRange(payments, invoices, range, propertyIds)) {
    const invoice = p.invoice_id === null ? undefined : invoiceById.get(p.invoice_id)
    const leaseId = p.lease_id ?? invoice?.lease_id ?? null
    const roomId = leaseId === null ? undefined : leaseById.get(leaseId)?.room_id
    total += p.amount
    if (roomId === undefined || !roomIds.has(roomId)) {
      unassigned.amount += p.amount
      unassigned.payments += 1
      continue
    }
    const bucket = income.get(roomId) ?? { amount: 0, payments: 0 }
    bucket.amount += p.amount
    bucket.payments += 1
    income.set(roomId, bucket)
  }
  const window = elapsedWindow(range, todayISO)
  const windowNights = window === null ? 0 : daysBetween(window.start, window.end) + 1
  const leasesByRoom = new Map<string, Lease[]>()
  for (const l of leases) {
    const list = leasesByRoom.get(l.room_id)
    if (list) list.push(l)
    else leasesByRoom.set(l.room_id, [l])
  }
  const rows = rooms.map((room): RentByRoomRow => {
    const inc = income.get(room.id) ?? { amount: 0, payments: 0 }
    const nights = occupiedNights(leasesByRoom.get(room.id) ?? [], room.id, range, todayISO)
    return {
      room,
      amount: inc.amount,
      payments: inc.payments,
      nights,
      windowNights,
      occupancy: windowNights > 0 && room.status !== 'maintenance' ? nights / windowNights : null,
      perNight: nights > 0 ? Math.round(inc.amount / nights) : null,
    }
  })
  rows.sort((a, b) => b.amount - a.amount || compareRoomNames(a.room.name, b.room.name))
  return { rows, unassigned, window, windowNights, untilToday: window !== null && window.end < range.end, total }
}

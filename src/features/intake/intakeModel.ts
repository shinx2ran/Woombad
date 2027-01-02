/**
 * Catat (SPEC 7.36): what the Catat page does with a read entry before a person confirms it: the values the existing
 * forms open with, the room(s) the entry can mean, and the short texts of the page. Pure functions; nothing is saved
 * and no amount is worked out here.
 */
import type { IntakeCheckIn, IntakeExpense, IntakeExtra } from '../../domain/intake'
import { isLeaseActiveOn } from '../../domain/occupancy'
import { formatCheckout, formatDate, formatRupiah } from '../../lib/format'
import type { Lease, Room } from '../../types/db'
import type { ExpenseDraft } from '../expenses/expenseUtils'
import type { RoomDisplayState } from '../properties/roomUtils'
import type { QuickCheckInInitial } from '../quick/QuickCheckInModal'

const FROM_MESSAGE = 'Diisi dari pesan: periksa semua isian sebelum menyimpan.'

/**
 * The quick check-in form's starting values for a read check-in; a value the message does not give is left out, so the
 * form keeps its own default. The rent is the form's "Total bayar" as written, also when it does not split evenly over
 * the nights (the form works with the total). A part payment (or none) unticks "Sudah dibayar lunas" and fills the DP;
 * a deposit that is not received unticks "Deposit sudah diterima". With neither a rent nor a payment both are left out,
 * and the form then takes nothing as received (never the room's rate as paid). `doubts` are further lines the form must show beside
 * the entry's own warnings.
 */
export function checkInInitial(entry: IntakeCheckIn, doubts: readonly string[] = []): QuickCheckInInitial {
  const initial: QuickCheckInInitial = {}
  const notes = [FROM_MESSAGE]
  if (entry.tenant_name) initial.name = entry.tenant_name
  if (entry.start_date) initial.startDate = entry.start_date
  if (entry.period_type) initial.kind = entry.period_type
  if (entry.quantity !== null && entry.quantity >= 1) initial.quantity = entry.quantity
  if (entry.rent_total !== null) initial.total = entry.rent_total
  else notes.push('Harga sewa tidak terbaca dari pesan: Total bayar mengikuti tarif kamar.')
  if (entry.paid_amount !== null) initial.paidAmount = entry.paid_amount
  if (entry.deposit !== null) initial.deposit = entry.deposit
  if (entry.deposit_unpaid) initial.depositNow = false
  if (entry.method) initial.method = entry.method
  const warnings = [...new Set([...(entry.warnings ?? []), ...doubts])]
  if (warnings.length > 0) initial.warnings = warnings
  initial.note = notes.join(' ')
  return initial
}

/** The expense form's starting values. The category is left at "Lain-lain" for the person to pick. */
export function expenseInitial(entry: IntakeExpense, today: string): ExpenseDraft {
  return {
    expense_date: entry.date ?? today,
    property_id: null,
    lease_id: null,
    category: 'other',
    amount: entry.amount ?? 0,
    description: entry.description ?? '',
    vendor: null,
    receipt_path: null,
  }
}

/** Extra charges have no step in the quick check-in: they are added on the lease afterwards (`simple`: SPEC 7.38). */
export function extraReminder(extra: IntakeExtra, simple = false): string {
  const how = simple ? 'tekan “Pembayaran & biaya” di layar awal, pilih kamarnya, lalu “Tambah biaya”.' : 'buka sewa itu lalu pilih Biaya tambahan.'
  return `Biaya tambahan belum tercatat: ${extra.name} ${formatRupiah(extra.amount)}. Setelah check-in, ${how}`
}

/** The rooms (of the kos shown) a read room name can be: one, several (same name in two kos) or none. */
export function roomsNamed(rooms: Room[], name: string | null): Room[] {
  return name ? rooms.filter((r) => r.name === name) : []
}

/**
 * The lease to check out in a room: the one holding it today. With two (the guest before has no check-out recorded and
 * the next one's stay has begun) the one who came first, as the room board names the occupant.
 */
export function activeLeaseInRoom(leases: Lease[], roomId: string, today: string): Lease | null {
  return (
    leases
      .filter((l) => l.room_id === roomId && l.status === 'active' && isLeaseActiveOn(l, today))
      .sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0))[0] ?? null
  )
}

/** The message names someone else than the tenant on the lease (a first name alone counts as the same person). */
export function namesDiffer(written: string | null, onLease: string | undefined): boolean {
  if (!written || !onLease) return false
  const a = written.trim().toLowerCase()
  const b = onLease.trim().toLowerCase()
  return !a.includes(b) && !b.includes(a)
}

/** Why a check-in cannot go into this room today, for the card's warning; null when it is free. */
export function roomTakenText(state: RoomDisplayState): string | null {
  if (state.occupancy === 'occupied') return roomStatusText(state).replace('Terisi', 'terisi')
  return state.kind === 'maintenance' ? 'sedang perbaikan' : null
}

/** One line of the room list. */
export function roomStatusText(state: RoomDisplayState): string {
  const who = state.tenant?.full_name ?? 'penyewa'
  if (state.occupancy === 'occupied' && state.lease) return `Terisi: ${who}, sampai ${formatCheckout(state.lease.end_date)}`
  if (state.kind === 'maintenance') return 'Perbaikan'
  if (state.occupancy === 'reserved') return `Kosong, dipesan ${who} mulai ${formatDate(state.startDate)}`
  return 'Kosong'
}

/**
 * The text a share (PWA share_target, or a link) brings: ?text= and ?url=; ?title= only when there is no text, so an
 * app's own heading is not read as part of the message. Null when the address brings none of them.
 */
export function sharedText(params: URLSearchParams): string | null {
  if (!['title', 'text', 'url'].some((k) => params.has(k))) return null
  const value = (k: string) => (params.get(k) ?? '').trim()
  const main = value('text') || value('title')
  const url = value('url')
  return [main, url && !main.includes(url) ? url : ''].filter(Boolean).join('\n')
}

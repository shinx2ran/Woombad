/**
 * What a "Hanya input" member may do with one stay (SPEC 7.38). Pure. The short view draws its buttons from this and a
 * deep link opens a sheet only when its button is there, so no link leads to more than the screen offers.
 */
import { depositBalance } from '../../domain/billing'
import { isLeaseReservedOn } from '../../domain/occupancy'
import type { Invoice, Lease, Payment } from '../../types/db'
import { openInvoicesSorted } from './leaseUtils'

export interface SimpleStayActions {
  /** Terima pembayaran: something is still owed (also after the check-out) */
  pay: boolean
  /** Bayar & perpanjang: nothing owed, the next period is paid */
  payNext: boolean
  /** Terima uang jaminan: agreed and not yet received, while the stay runs */
  deposit: boolean
  /** Tambah biaya: also after the check-out (damage found later) */
  charge: boolean
  /** Check-out penyewa: not before the first day of a booking */
  checkout: boolean
  /** Ubah check-in */
  correct: boolean
  /** Ubah pembayaran: only while the stay runs (payments_correction_guard) */
  editPayments: boolean
}

export function simpleStayActions(lease: Lease, leaseInvoices: Invoice[], payments: Payment[], canCorrect: boolean, today: string): SimpleStayActions {
  const active = lease.status === 'active'
  const cancelled = lease.status === 'cancelled'
  const owes = !cancelled && openInvoicesSorted(lease.id, leaseInvoices, payments).length > 0
  return {
    pay: owes,
    payNext: active && !owes,
    deposit: active && depositBalance(lease, payments, []).shortfall > 0,
    charge: !cancelled,
    checkout: active && !isLeaseReservedOn(lease, today),
    correct: canCorrect && !cancelled,
    editPayments: canCorrect && active,
  }
}

/** The sheet a deep link (/sewa/<id>?action=…) opens for them; null = just the short view, as for every closed action. */
export function simpleSheetFor(action: string, may: SimpleStayActions): 'pay' | 'invoice' | 'charge' | 'deposit' | 'checkout' | 'correct' | null {
  if (action === 'bayar' && may.pay) return 'pay'
  if (action === 'bayar-perpanjang' && may.payNext) return 'invoice'
  // "Lanjutkan tambah biaya" on the first screen
  if (action === 'biaya' && may.charge) return 'charge'
  // "Lanjutkan terima uang jaminan" on the first screen
  if (action === 'jaminan' && may.deposit) return 'deposit'
  if (action === 'checkout' && may.checkout) return 'checkout'
  if (action === 'koreksi' && may.correct) return 'correct'
  return null
}

/** Every payment of the stay, newest first: also one that names only the bill it pays. */
export function stayPayments(lease: Pick<Lease, 'id'>, leaseInvoices: Invoice[], payments: Payment[]): Payment[] {
  const bills = new Set(leaseInvoices.map((i) => i.id))
  return payments
    .filter((p) => p.lease_id === lease.id || (p.invoice_id !== null && bills.has(p.invoice_id)))
    .sort((a, b) => b.paid_at.localeCompare(a.paid_at) || b.created_at.localeCompare(a.created_at))
}

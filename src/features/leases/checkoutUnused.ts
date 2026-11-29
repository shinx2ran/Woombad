/**
 * Checkout with nights already paid (SPEC 7.33.10): what the checkout sheet tells the owner when the chosen check-out date
 * leaves paid nights unused. Information only: no amount is changed and nothing is refunded by the app. Pure.
 *
 * The count is moveCredit.unusedPaidRent from the check-out day (the night of that day is already empty, SPEC 7.3): the
 * settled invoices that run on without a gap, the one in progress and the ones after it. Invoices whose DP refund is
 * still to be recorded by this very checkout (`refundedIds`, unrecordedRentRefunds) are left out: the app returns that
 * money itself. The older "paid ahead" note names the fully paid invoices that start on or after the check-out day;
 * those the run already counts are taken out of it (`otherPaidAhead`), so the same nights or rupiah are never stated twice.
 */
import type { Invoice, Payment } from '../../types/db'
import { formatDate, formatRupiah } from '../../lib/format'
import { unusedPaidRent, type UnusedPaidRent } from './moveCredit'

export interface CheckoutUnused extends UnusedPaidRent {
  /** the information box text; null when no paid night is left unused */
  text: string | null
  /** the paid-ahead invoices (start on or after the check-out day) that the box above does NOT already count */
  otherPaidAhead: Invoice[]
}

export function checkoutUnused(
  leaseId: string,
  invoices: readonly Invoice[],
  payments: Payment[],
  checkoutDate: string,
  /** fully paid invoices that start on or after the check-out day (futureInvoicesAtCheckout().paid), refund-pending ones already removed */
  paidAhead: Invoice[],
  /** invoice ids whose DP refund this checkout records itself */
  refundedIds: ReadonlySet<string> = new Set(),
): CheckoutUnused {
  const counted = invoices.filter((i) => !refundedIds.has(i.id))
  const unused = unusedPaidRent(leaseId, counted, payments, checkoutDate)
  if (unused.nights <= 0 || !unused.paidThrough) return { ...unused, text: null, otherPaidAhead: paidAhead }
  const through = unused.paidThrough
  // an invoice the run counted starts on or before the last paid night (the run has no gaps)
  const otherPaidAhead = paidAhead.filter((i) => i.total_amount <= 0 || i.period_start.slice(0, 10) > through)
  const sameYear = through.slice(0, 4) === checkoutDate.slice(0, 4)
  const text =
    `Sudah dibayar sampai malam ${formatDate(through, sameYear ? 'd MMM' : 'd MMM yyyy')}: ${unused.nights} malam (${formatRupiah(unused.amount)}) ` +
    `belum terpakai bila check-out ${formatDate(checkoutDate, 'd MMM')}. Aplikasi tidak mengembalikannya otomatis: ` +
    `bila disepakati dikembalikan, catat sebagai pengeluaran 'Pengembalian Sewa' pada sewa ini.`
  return { ...unused, text, otherPaidAhead }
}

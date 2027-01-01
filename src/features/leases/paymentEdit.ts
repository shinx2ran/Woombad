/**
 * Ubah pembayaran (SPEC 7.5): correct the amount, date, method or note of a payment that was recorded by mistake.
 * For owner/admin and who may correct (SPEC 7.37). The invoice it pays, and whether it is
 * rent, deposit or other income, stay as they are: a payment on the wrong invoice is deleted and recorded again.
 */
import { depositBalance, outstandingFor } from '../../domain/billing'
import { daysBetween } from '../../domain/period'
import { depositReceivedWarning } from '../../domain/stayCheck'
import { formatDate, formatRupiah } from '../../lib/format'
import { PAYMENT_DATE_FUTURE_MESSAGE, PAYMENT_DATE_TOO_OLD_MESSAGE, PAYMENT_STAY_OVER_MESSAGE, paymentDateTooOld } from '../../lib/repo/types'
import type { Expense, Invoice, Lease, Payment, PaymentMethod } from '../../types/db'

export interface PaymentEditPatch {
  amount: number
  paid_at: string
  method: PaymentMethod
  notes: string | null
}

/**
 * A rent payment taken from the deposit ("potong jaminan", method 'deposit') moves money between the deposit and
 * the invoice: its amount and method are locked here (delete and record again), only date and note can change.
 */
export function paymentEditLocks(payment: Pick<Payment, 'method'>): { amount: boolean; method: boolean } {
  const fromDeposit = payment.method === 'deposit'
  return { amount: fromDeposit, method: fromDeposit }
}

export interface PaymentEditContext {
  /** the invoice the payment pays (rent), else null */
  invoice: Invoice | null
  /** all payments of the org or lease (the edited one included, as stored) */
  payments: Payment[]
  /** the lease: what a deposit payment belongs to, and whether the tenant still lives there */
  lease: Lease | null
  expenses: Expense[]
  /**
   * today, set when the person is not owner/admin: they change payments only while the stay runs, and may not date one
   * ahead or far before it was entered, nor turn it into 'Lainnya', where
   * the owner's cash count and transfer check would not see it (payments_correction_guard)
   */
  staffToday?: string
}

export { PAYMENT_DATE_FUTURE_MESSAGE }
export const PAYMENT_METHOD_OTHER_MESSAGE = 'Hanya pemilik/admin yang dapat mengubah metode pembayaran menjadi cara lain.'

export function validatePaymentEdit(payment: Payment, patch: PaymentEditPatch, ctx: PaymentEditContext): string | null {
  if (ctx.staffToday !== undefined && ctx.lease && ctx.lease.status !== 'active') return PAYMENT_STAY_OVER_MESSAGE
  if (!Number.isInteger(patch.amount) || patch.amount <= 0) return 'Jumlah pembayaran harus lebih dari 0.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.paid_at)) return 'Isi tanggal bayar.'
  const locks = paymentEditLocks(payment)
  if (locks.amount && patch.amount !== payment.amount) return 'Pembayaran dari jaminan tidak bisa diubah jumlahnya: hapus lalu catat ulang.'
  if (locks.method && patch.method !== payment.method) return 'Metode pembayaran dari jaminan tidak bisa diubah: hapus lalu catat ulang.'
  if (!locks.method && patch.method === 'deposit') return 'Potong jaminan dicatat lewat Bayar, bukan dengan mengubah pembayaran.'

  if (ctx.staffToday !== undefined) {
    if (patch.method === 'other' && payment.method !== 'other') return PAYMENT_METHOD_OTHER_MESSAGE
    if (patch.paid_at !== payment.paid_at && patch.paid_at > ctx.staffToday) return PAYMENT_DATE_FUTURE_MESSAGE
    if (paymentDateTooOld(payment, patch.paid_at)) return PAYMENT_DATE_TOO_OLD_MESSAGE
  }

  // the edited payment counts with its new amount in every total below
  const others = ctx.payments.filter((p) => p.id !== payment.id)
  if (payment.kind === 'rent' && ctx.invoice) {
    const room = outstandingFor(ctx.invoice, others)
    if (patch.amount > room) return `Jumlah melebihi sisa tagihan ${ctx.invoice.invoice_number} (${formatRupiah(room)}).`
  }
  if (payment.kind === 'deposit' && ctx.lease) {
    const after = depositBalance(ctx.lease, [...others, { ...payment, amount: patch.amount }], ctx.expenses)
    if (after.held < 0) {
      const used = after.applied + after.returned
      return `Jaminan yang sudah dipakai/dikembalikan (${formatRupiah(used)}) lebih besar dari jumlah ini.`
    }
  }
  return null
}

/** a payment moved by more than this many days is questioned */
export const PAYMENT_DATE_SHIFT_DAYS = 7

/**
 * What looks like a slip in the new amount or date; questions to tick, never a refusal. `lease` and `received` (the deposit
 * recorded so far, this payment included): a deposit payment is also held against the agreed deposit, as where it is
 * recorded (SPEC 7.38.2).
 */
export function paymentEditQuestions(payment: Payment, patch: PaymentEditPatch, deposit?: { lease: Lease; received: number }): string[] {
  const questions: string[] = []
  if (patch.amount > 0 && (patch.amount < payment.amount / 2 || patch.amount > payment.amount * 2)) {
    questions.push(`Jumlah berubah dari ${formatRupiah(payment.amount)} menjadi ${formatRupiah(patch.amount)}. Sudah benar?`)
  } else if (deposit && payment.kind === 'deposit' && patch.amount !== payment.amount) {
    const { lease, received } = deposit
    const question = depositReceivedWarning({ amount: patch.amount, agreed: lease.deposit_amount, received: received - payment.amount, pricePerPeriod: lease.price_per_period, periodType: lease.period_type })
    if (question) questions.push(question)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(patch.paid_at) && Math.abs(daysBetween(payment.paid_at, patch.paid_at)) > PAYMENT_DATE_SHIFT_DAYS) {
    questions.push(`Tanggal bayar berubah dari ${formatDate(payment.paid_at)} ke ${formatDate(patch.paid_at)}. Sudah benar?`)
  }
  return questions
}

/** True when nothing would change (Simpan stays off); a blank note equals no note. */
export function isSamePayment(payment: Payment, patch: PaymentEditPatch): boolean {
  const note = (n: string | null) => n?.trim() || null
  return patch.amount === payment.amount && patch.paid_at === payment.paid_at && patch.method === payment.method && note(patch.notes) === note(payment.notes)
}

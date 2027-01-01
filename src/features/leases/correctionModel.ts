/**
 * 'Koreksi harga / tanggal' (SPEC 7.37): what a correction of a saved stay changes, what it means for the money and
 * what has to be written. Pure (no I/O): the dialog previews with it and useLeaseActions.correctLease writes the same
 * plan, rebuilt from the same snapshot.
 *
 * Only the LATEST non-void rent invoice is corrected; earlier ones are never re-priced. Dates follow SPEC 7.3: stored
 * ends are last nights, the fields show check-out days.
 *
 * Worked by hand (a discount): 3 nights x Rp 150.000 less a one-off discount of Rp 50.000 = Rp 400.000. The total should
 * have been Rp 490.000: (490.000 + 50.000) / 3 = 180.000 a night, base 540.000, discount still 50.000.
 *
 * Worked by hand: a daily stay of 17–20 Okt (3 nights, Rp 450.000 = 3 x 150.000, paid Rp 450.000). The guest really
 * left on 21 Okt and the price was Rp 600.000. The new last night is 20 Okt, so the invoice now covers 4 nights:
 * price per night = 600.000 / 4 = 150.000, the invoice's base = 600.000 - 0 add-ons - 0 extra + 0 discount = 600.000,
 * paid stays 450.000, so 600.000 - 450.000 = 150.000 is 'Kurang bayar'.
 *
 * Worked by hand (an extra bed per night): 3 nights x (150.000 + 50.000) = 600.000, really 4 nights for 800.000. The extra
 * bed is 4 x 50.000 = 200.000, so (800.000 - 200.000) / 4 = 150.000 a night: the agreed price did not change.
 */
import type { Expense, Invoice, Lease, LeaseAddon, Payment, PeriodType, Tenant } from '../../types/db'
import { PERIOD_UNIT_LABEL } from '../../types/db'
import { activeInvoicesSorted, computeAddonsAmount, depositBalance, invoicePeriodType } from '../../domain/billing'
import { guardedNights, overlappingLease } from '../../domain/occupancy'
import { addDaysISO, daysBetween, periodBounds, periodsToCover } from '../../domain/period'
import { implausiblePrice } from '../../domain/priceCheck'
import { depositClearedMessage, depositWarning, shiftWarning, stayWarnings, type StayWarning, type StayWarningCode } from '../../domain/stayCheck'
import { checkoutISO, formatDate, formatRupiah, formatStay, lastNightISO, toDateISO } from '../../lib/format'
import { CANCEL_CHECKIN_MAX_DAYS, REVISE_CHECKOUT_FUTURE_MESSAGE } from '../../lib/repo/types'
import { planLeaseRedate, redateDataChanged, type LeaseRedatePlan } from './redate'

/** The saved records a correction starts from (a snapshot taken when the dialog opens). */
export interface CorrectionBase {
  lease: Lease
  /** every invoice of the lease (void ones and charges too: a start-date correction moves them all) */
  invoices: Invoice[]
  /** the latest non-void rent invoice, null when the stay was never billed */
  invoice: Invoice | null
  /** non-void rent invoices: more than one means earlier ones stay as they are */
  rentCount: number
  /** the rent payments of `invoice`, oldest first */
  payments: Payment[]
  /** the lease's add-ons: what is paid per night, week or month follows a corrected number of them */
  addons: LeaseAddon[]
  /** uang jaminan recorded as received for the lease */
  depositReceived: number
  /** the payments that recorded it */
  depositPayments: Payment[]
  /** uang jaminan already deducted or given back: what was received cannot be less */
  depositUsed: number
  /** the stay is over and the person is no owner/admin: what was received is shown, not changed (payments_correction_guard) */
  paymentsLocked?: boolean
}

export interface CorrectionForm {
  startDate: string
  /** check-out day as typed; null = not touched (it follows a changed check-in) */
  checkoutDate: string | null
  /** total of the latest rent invoice */
  total: number
  deposit: number
  /** amount of the one rent payment; null when it cannot be edited here */
  received: number | null
  /** amount of the one deposit payment; null (or left out) when it cannot be edited here */
  depositReceived?: number | null
  reason: string
}

export type CorrectionKey = 'start' | 'checkout' | 'quantity' | 'total' | 'addons' | 'price' | 'deposit' | 'received' | 'depositReceived'

export interface CorrectionChange {
  key: CorrectionKey
  label: string
  from: string
  to: string
}

export interface CorrectionContext {
  /** leases of the org, or at least of the room: double booking */
  leases: Lease[]
  tenants?: Pick<Tenant, 'id' | 'full_name'>[]
  /** the room's rate for the lease's period type, null when unset */
  standardRate: number | null
  today: string
}

export interface CorrectionPlan {
  /** the check-out day the field shows */
  checkoutDate: string
  changes: CorrectionChange[]
  /** why it cannot be saved, null when it can */
  error: string | null
  /** 'Kurang bayar Rp X: …' / 'Lebih bayar …' / 'Tidak ada selisih uang'; null without an invoice or without changes */
  moneyText: string | null
  /** a corrected bill with a price of its own: says that the agreed price stays; else null */
  priceNote: string | null
  /** set when the deposit changes and the agreed one differs from what is recorded as received */
  depositText: string | null
  warnings: StayWarning[]
  /** implausiblePrice's question about the new price per period */
  priceMessage: string | null
  /** the new start date, saved through redateLease; null = unchanged */
  newStart: string | null
  /** the last night to write in that same step, when the stay with its check-out only moved along would clash; else null */
  redateEnd: string | null
  /** the latest invoice's new amounts, last night and number of periods; null = the invoice is not touched */
  invoicePatch: { base_amount: number; discount_amount: number; addons_amount?: number; period_end?: string; quantity?: number } | null
  /** the new amount of the one rent payment; null = unchanged */
  paymentAmount: number | null
  /** the new amount of the one deposit payment; null = unchanged */
  depositPaymentAmount: number | null
  /** lower the payment before the invoice: the database refuses a total below what is recorded as paid */
  paymentFirst: boolean
  leasePatch: { price_per_period?: number; deposit_amount?: number; end_date?: string }
  /** ended lease: the corrected check-out day (revise_checkout) */
  newCheckout: string | null
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function correctionBase(lease: Lease, invoices: Invoice[], payments: Payment[], expenses: Expense[] = [], addons: LeaseAddon[] = []): CorrectionBase {
  const own = invoices.filter((i) => i.lease_id === lease.id)
  const rent = activeInvoicesSorted(own)
  const invoice = rent.length > 0 ? rent[rent.length - 1] : null
  const deposit = depositBalance(lease, payments, expenses)
  return {
    lease,
    invoices: own,
    invoice,
    rentCount: rent.length,
    payments: invoice
      ? payments.filter((p) => p.invoice_id === invoice.id && p.kind === 'rent').sort((a, b) => a.paid_at.localeCompare(b.paid_at) || a.created_at.localeCompare(b.created_at))
      : [],
    addons: addons.filter((a) => a.lease_id === lease.id),
    depositReceived: deposit.received,
    depositPayments: payments.filter((p) => p.lease_id === lease.id && p.kind === 'deposit'),
    depositUsed: deposit.applied + deposit.returned,
  }
}

/**
 * True when fresh rows no longer match the snapshot the person is correcting (another phone): the lease's dates,
 * status, room, type, price or deposit; the lease's invoices; the latest invoice's amounts; its add-ons; or its payments
 * (amount, day, method or note: the save must not put an old one back). Saving
 * then would overwrite a change nobody saw here, so nothing is written.
 */
export function correctionDataChanged(base: CorrectionBase, lease: Lease, invoices: Invoice[], payments: Payment[], addons: LeaseAddon[] = base.addons): boolean {
  if (redateDataChanged(base.lease, base.invoices, lease, invoices)) return true
  const leaseKeys = ['price_per_period', 'deposit_amount', 'checkout_date'] as const
  if (leaseKeys.some((k) => (base.lease[k] ?? null) !== (lease[k] ?? null))) return true
  const fresh = correctionBase(lease, invoices, payments)
  const amounts = ['id', 'quantity', 'base_amount', 'addons_amount', 'extra_amount', 'discount_amount', 'total_amount'] as const
  if (amounts.some((k) => base.invoice?.[k] !== fresh.invoice?.[k])) return true
  const extras = (rows: LeaseAddon[]) => rows.map((a) => JSON.stringify([a.id, a.amount, a.billing])).sort().join()
  if (extras(base.addons) !== extras(addons)) return true
  const money = (rows: Payment[]) => rows.map((p) => JSON.stringify([p.id, p.amount, p.paid_at, p.method, p.notes ?? ''])).sort().join()
  return money(base.payments) !== money(fresh.payments) || money(base.depositPayments) !== money(fresh.depositPayments)
}

/**
 * A correction by mistake is a fresh one: who may correct but is no owner/admin cancels a check-in only while the day it
 * started and the day it was entered are at most CANCEL_CHECKIN_MAX_DAYS ago (public.cancel_mistaken_checkin).
 */
export function checkinTooOldToCancel(lease: Pick<Lease, 'start_date' | 'created_at'>, today: string): boolean {
  const entered = toDateISO(new Date(lease.created_at))
  const since = entered < lease.start_date ? entered : lease.start_date
  return daysBetween(since, today) > CANCEL_CHECKIN_MAX_DAYS
}

/** The one rent payment whose amount can be corrected here: 'potong jaminan' keeps its amount (SPEC 7.5). */
export function editablePayment(base: CorrectionBase): Payment | null {
  if (base.paymentsLocked) return null
  const [only, ...more] = base.payments
  return only && more.length === 0 && only.method !== 'deposit' ? only : null
}

/** The one deposit payment whose amount can be corrected here. */
export function editableDeposit(base: CorrectionBase): Payment | null {
  if (base.paymentsLocked) return null
  const [only, ...more] = base.depositPayments
  return only && more.length === 0 && only.method !== 'deposit' ? only : null
}

/** The saved check-out day: an ended lease's checkout_date, else the day after the lease's last night. */
export function savedCheckout(lease: Lease): string {
  return lease.status === 'ended' && lease.checkout_date ? lease.checkout_date : checkoutISO(lease.end_date)
}

/** An ended lease without a recorded check-out day (old data) has nothing revise_checkout could correct. */
export function checkoutEditable(lease: Lease): boolean {
  return lease.status === 'active' || (lease.status === 'ended' && Boolean(lease.checkout_date))
}

export function initialCorrection(base: CorrectionBase): CorrectionForm {
  return {
    startDate: base.lease.start_date,
    checkoutDate: null,
    total: base.invoice?.total_amount ?? 0,
    deposit: base.lease.deposit_amount,
    received: editablePayment(base)?.amount ?? null,
    depositReceived: editableDeposit(base)?.amount ?? null,
    reason: '',
  }
}

/**
 * The last night after n periods from `start`. Months are counted from the check-in day (`anchor`), as the bills are made
 * (periodBounds): after a check-in on 31 Jan the month from 28 Feb ends on 30 Mar, not on 27 Mar. A bill that starts
 * between those days counts from its own first day.
 */
function periodEnds(anchor: string, start: string, type: PeriodType): (n: number) => string {
  if (start > anchor) {
    const guess = periodsToCover(anchor, start, type)
    for (const k of [guess - 1, guess]) {
      if (k > 0 && periodBounds(anchor, type, k, 1).start === start) return (n) => periodBounds(anchor, type, k, n).end
    }
  }
  return (n) => periodBounds(start, type, 0, n).end
}

/** [start, lastNight] as whole periods and the days left over, e.g. one month and three days. */
function periodsAndDays(anchor: string, start: string, lastNight: string, type: PeriodType): { periods: number; days: number } {
  const end = periodEnds(anchor, start, type)
  let periods = periodsToCover(start, lastNight, type)
  while (periods > 0 && end(periods) > lastNight) periods--
  const from = periods > 0 ? addDaysISO(end(periods), 1) : start
  return { periods, days: Math.max(0, daysBetween(from, lastNight) + 1) }
}

/** n when [start, lastNight] is exactly n whole periods, else null. */
function wholePeriods(anchor: string, start: string, lastNight: string, type: PeriodType): number | null {
  if (lastNight < start) return null
  const { periods, days } = periodsAndDays(anchor, start, lastNight, type)
  return periods > 0 && days === 0 ? periods : null
}

/**
 * Free periods of an invoice (SPEC 7.4: the discount is price x bonus periods); 0 for any other discount. The price is the
 * invoice's own (base / periods): the lease may have a new one already, when an earlier try saved only that.
 */
function bonusPeriods(invoice: Invoice, periods: number): number {
  if (invoice.discount_amount <= 0 || invoice.base_amount <= 0 || periods < 2) return 0
  const price = invoice.base_amount / periods
  const n = Math.round(invoice.discount_amount / price)
  // a price rounded from the total is off by at most half a rupiah per period
  return n > 0 && n < periods && Math.abs(invoice.discount_amount - n * price) <= n ? n : 0
}

/**
 * The agreed price before an earlier correction set it, read from the note lines those corrections left
 * (correctionNoteLine): the newest line that made the price what it is now, followed back through the ones before it.
 * null when no correction did.
 */
function priceBeforeCorrections(lease: Pick<Lease, 'notes' | 'price_per_period'>, unit: string): number | null {
  const rupiah = (text: string) => Number(text.replace(/\./g, ''))
  let found: number | null = null
  for (const line of (lease.notes ?? '').split('\n').reverse()) {
    const m = /^Koreksi [^:]+: [^;]*\bharga per (\S+) Rp\s?([\d.]+) → Rp\s?([\d.]+)/.exec(line)
    if (m && m[1] === unit && rupiah(m[3]!) === (found ?? lease.price_per_period)) found = rupiah(m[2]!)
  }
  return found
}

export function moneyLine(difference: number): string {
  if (difference > 0) return `Kurang bayar ${formatRupiah(difference)}: tagih ke penyewa`
  if (difference < 0) return `Lebih bayar ${formatRupiah(-difference)}: kembalikan atau catat sebagai titipan`
  return 'Tidak ada selisih uang'
}

export function belowPaidMessage(total: number, paid: number): string {
  return `Belum bisa disimpan: total sewa ${formatRupiah(total)} lebih kecil dari uang sewa yang tercatat diterima ${formatRupiah(paid)}.`
}

/** SPEC 7.37.2: what is said where the money received of a finished stay cannot be changed */
export const PAYMENTS_LOCKED_MESSAGE = 'Penyewa sudah check-out: uang yang sudah diterima hanya bisa diubah pemilik.'

export function planCorrection(base: CorrectionBase, form: CorrectionForm, ctx: CorrectionContext): CorrectionPlan {
  const { lease, invoice } = base
  const active = lease.status === 'active'
  const type = lease.period_type
  const unit = PERIOD_UNIT_LABEL[type]
  const errors: string[] = []

  // ----- check-in: only an active lease moves, and it takes every period with it (redate) -----
  const startDate = active ? form.startDate : lease.start_date
  const startChanged = startDate !== lease.start_date
  let redate: LeaseRedatePlan | null = null
  const redateOptions = { leases: ctx.leases, tenants: ctx.tenants }
  if (startChanged) redate = planLeaseRedate(lease, base.invoices, startDate, redateOptions)
  const movedStart = redate && redate.lease.start_date === startDate ? startDate : lease.start_date
  const moved = invoice ? redate?.patches.find((p) => p.id === invoice.id) : undefined

  // ----- check-out -----
  const oldCheckout = savedCheckout(lease)
  const plannedEnd = active ? (redate?.lease.end_date ?? lease.end_date) : lastNightISO(oldCheckout)
  const typed = checkoutEditable(lease) ? form.checkoutDate : null
  const checkoutDate = typed ?? (active ? checkoutISO(plannedEnd) : oldCheckout)
  const validCheckout = ISO_DATE.test(checkoutDate)
  if (!validCheckout) errors.push('Isi tanggal keluar.')
  const endDate = validCheckout ? lastNightISO(checkoutDate) : plannedEnd
  const checkoutChanged = validCheckout && checkoutDate !== oldCheckout
  // SPEC 7.37.3: a conflict is judged on the stay as it will be. Moved a day later with the check-out typed back, it does
  // not reach the guest who arrives on that day, although the stay only moved along would.
  let redateEnd: string | null = null
  let redateError = redate?.error ?? null
  if (redate?.conflict && typed !== null && validCheckout && endDate >= startDate && endDate < redate.lease.end_date) {
    redateError = planLeaseRedate(lease, base.invoices, startDate, { ...redateOptions, endAt: endDate }).error
    if (!redateError) redateEnd = endDate
  }
  if (redateError) errors.unshift(redateError)
  /** the last night differs from where a redate alone would leave it */
  const endMoves = active && endDate !== plannedEnd
  if (endMoves && endDate < movedStart) errors.push('Tanggal keluar harus sesudah tanggal masuk.')
  if (!active && checkoutChanged && checkoutDate < lease.start_date) errors.push('Tanggal keluar tidak boleh sebelum tanggal masuk.')
  if (!active && checkoutChanged && checkoutDate > ctx.today && checkoutDate > oldCheckout) errors.push(REVISE_CHECKOUT_FUTURE_MESSAGE)

  const periodStart = moved?.period_start ?? invoice?.period_start ?? movedStart
  const periodEndBefore = moved?.period_end ?? invoice?.period_end ?? plannedEnd
  /**
   * The latest invoice's last night moves with the check-out. For an ended stay only when it was billed up to the day he
   * left: a guest who left early keeps the bill for the nights he had paid.
   */
  const endFollows = invoice !== null && !active && checkoutChanged && invoice.period_end === lastNightISO(oldCheckout) && endDate >= invoice.period_start
  const billMoves = endMoves || endFollows
  if (invoice && endMoves && endDate >= movedStart && endDate < periodStart) {
    errors.push(`Tanggal keluar lebih awal dari tagihan terakhir (mulai ${formatDate(periodStart)}). Minta pemilik membetulkan tagihannya dulu.`)
  }

  // a later day must find the room free (the database refuses it too, but only after the earlier steps were saved)
  if (endMoves && endDate > plannedEnd) {
    const before = { ...lease, start_date: movedStart, end_date: plannedEnd }
    const nights = guardedNights(before, { ...before, end_date: endDate }, ctx.today)
    if (nights && overlappingLease(ctx.leases, lease.room_id, nights.from, nights.to, lease.id)) {
      errors.push('Kamar sudah terisi atau dipesan pada tanggal itu.')
    }
  }
  if (!active && checkoutChanged && checkoutDate > oldCheckout) {
    const from = oldCheckout > lease.start_date ? oldCheckout : lease.start_date
    if (overlappingLease(ctx.leases, lease.room_id, from, endDate, lease.id)) errors.push('Kamar sudah terisi atau dipesan pada tanggal itu.')
  }

  /** nights of an ended stay after its last bill: the bill does not follow him there, so nobody would ask for them */
  const unbilled = invoice && !active && checkoutChanged && !endFollows && endDate > invoice.period_end ? daysBetween(invoice.period_end, endDate) : 0
  /** bills of an ended stay for nights after the corrected check-out day: they stay as they are, so they must be named */
  const billedAfter = !active && checkoutChanged ? activeInvoicesSorted(base.invoices).filter((i) => i.period_start > endDate) : []
  const billedAfterSum = billedAfter.reduce((sum, i) => sum + i.total_amount, 0)

  // ----- the latest invoice and the price per period -----
  const totalChanged = invoice !== null && form.total !== invoice.total_amount
  const sameUnit = invoice !== null && invoicePeriodType(invoice, lease) === type
  /** whole periods of the bill's dates as stored, and as they will be (bonus periods included); null = not whole, or another unit */
  const datePeriods = invoice && sameUnit ? wholePeriods(lease.start_date, invoice.period_start, invoice.period_end, type) : null
  const whole = invoice && sameUnit ? wholePeriods(movedStart, periodStart, billMoves ? endDate : periodEndBefore, type) : null
  /**
   * SPEC 7.37.3: the stored dates say another number of periods than the bill: a correction that stopped after its check-in
   * step, or one made before SPEC 7.38. `quantity` is the number its amounts were made with, so this save finishes it.
   */
  const unfinished = invoice !== null && datePeriods !== null && datePeriods !== invoice.quantity && invoice.quantity !== 1
  /**
   * A 'Periode khusus' bill (buildInvoiceDraft) says 1 whatever its length: its price and add-ons were made for the whole
   * of it, so neither follows the nights. A correction that stopped half-way never leaves a 1: it only shortens the dates.
   */
  const custom = invoice !== null && datePeriods !== null && datePeriods > 1 && invoice.quantity === 1
  const newQuantity = !custom && (billMoves || unfinished) && whole !== null && whole !== invoice?.quantity ? whole : null
  /** add-ons per period follow the number of periods, when the bill was made with just these add-ons */
  let addonsAmount = invoice?.addons_amount ?? 0
  if (invoice && newQuantity !== null) {
    const first = [false, true].find((f) => computeAddonsAmount(base.addons, invoice.quantity, f) === invoice.addons_amount)
    if (first !== undefined) addonsAmount = computeAddonsAmount(base.addons, newQuantity, first)
  }
  const addonsChanged = invoice !== null && addonsAmount !== invoice.addons_amount
  /** the rent part of an invoice total: add-ons, electricity and fines are not part of the price per period */
  const feesBefore = invoice ? invoice.addons_amount + invoice.extra_amount : 0
  const fees = invoice ? addonsAmount + invoice.extra_amount : 0
  const newRent = invoice ? form.total - fees : null
  /** periods the invoice pays for after the correction (bonus periods left out) */
  let paidPeriods: number | null = null
  let bonus = 0
  let bonusDropped = false
  /** set when the billed stay is no whole number of periods: its total says nothing about the price of one */
  let partial: { periods: number; days: number; moved: boolean; free: number } | null = null
  if (invoice && sameUnit) {
    bonus = bonusPeriods(invoice, datePeriods ?? invoice.quantity) || (unfinished ? bonusPeriods(invoice, invoice.quantity) : 0)
    const newPeriodEnd = billMoves ? endDate : periodEndBefore
    // counted from the dates when they are whole periods (`whole`). A few extra days of a month are not another month:
    // `quantity` then.
    // shortened until every month (week, night) left is paid for: there is no free one any more
    if (bonus > 0 && (billMoves || unfinished) && whole !== null && (whole <= bonus || newRent === whole * lease.price_per_period)) {
      bonus = 0
      bonusDropped = true
    }
    paidPeriods = Math.max(1, (whole ?? invoice.quantity) - bonus)
    if (whole === null && newPeriodEnd >= periodStart) partial = { ...periodsAndDays(movedStart, periodStart, newPeriodEnd, type), moved: billMoves, free: bonus }
  }

  // SPEC 7.37.3: a price "khusus untuk tagihan ini" (SPEC 5.4) is not the agreed one: correcting such a bill changes the bill
  // alone, else every later "Bayar & perpanjang" would start from it. Rounded from a total it is off by less than a rupiah.
  // The only bill of a stay is no such bill: it differs from the agreed price after a correction in two steps or one saved
  // by half, and the agreed price must follow it. `quantity` counts too: an unfinished bill has its dates but not its price.
  const agreedAt = (periods: number) => Math.abs(invoice!.base_amount / Math.max(1, periods) - lease.price_per_period) <= 1
  const ownBillOnly = invoice !== null && sameUnit && base.rentCount > 1 && !agreedAt(datePeriods ?? invoice.quantity) && !agreedAt(invoice.quantity)
  /** the price per period of this bill before the correction */
  const priceBefore = ownBillOnly && datePeriods !== null ? Math.round(invoice.base_amount / datePeriods) : lease.price_per_period
  let price = priceBefore
  let discount = bonusDropped ? 0 : (invoice?.discount_amount ?? 0)
  /** a discount that is not the price of free periods stays as it is, and is no part of the price per period */
  const oneOff = bonus > 0 ? 0 : discount
  if (totalChanged || addonsChanged) {
    if (form.total <= 0) errors.push('Total sewa harus lebih dari 0.')
    else if (fees > 0 && form.total <= fees) errors.push(`Total sewa harus lebih besar dari biaya tambahan di tagihan ini (${formatRupiah(fees)}).`)
    else if (totalChanged && paidPeriods !== null && !partial) {
      price = Math.round((newRent! + oneOff) / paidPeriods)
      if (bonus > 0) discount = price * bonus
    }
  }
  /**
   * The only bill, its total corrected first and its dates now: the first correction divided the right total by the wrong
   * number of nights, so the price is counted again. Only when that brings it back towards the price before that correction
   * (without a note of one: exactly to the room's rate). A guest who leaves a night early without money back, or a total
   * forgotten with a night more, moves away from it: then the agreed price stays and the sum is asked about.
   */
  const earlierPrice = priceBeforeCorrections(lease, unit)
  let expectedPrice: number | undefined
  if (!totalChanged && billMoves && newQuantity !== null && base.rentCount === 1 && !partial && bonus === 0 && !bonusDropped && paidPeriods !== null) {
    const again = Math.round((newRent! + oneOff) / paidPeriods)
    const closer = earlierPrice !== null ? Math.abs(again - earlierPrice) < Math.abs(price - earlierPrice) : ctx.standardRate !== null && Math.abs(again - ctx.standardRate) <= 1
    if (again > 0 && again !== price && closer) {
      price = again
      expectedPrice = earlierPrice ?? undefined
    }
  }
  const priceChanged = !ownBillOnly && price !== lease.price_per_period

  // ----- money received -----
  const payment = editablePayment(base)
  const received = payment ? (form.received ?? payment.amount) : null
  const receivedChanged = payment !== null && received !== payment.amount
  if (receivedChanged && (received === null || received <= 0)) {
    errors.push('Uang sewa diterima harus lebih dari 0. Bila uangnya tidak ada, minta pemilik menghapus pembayarannya.')
  }
  const paidBefore = base.payments.reduce((sum, p) => sum + p.amount, 0)
  const paidAfter = receivedChanged ? paidBefore - payment!.amount + received! : paidBefore
  if (invoice && (totalChanged || receivedChanged) && paidAfter > form.total) {
    // with one payment the other figure is on the same screen: it may be the one that was typed wrong
    errors.push(belowPaidMessage(form.total, paidAfter) + (base.paymentsLocked ? ` ${PAYMENTS_LOCKED_MESSAGE}` : payment && !receivedChanged ? ' Kalau uang yang diterima juga salah, ubah “Uang sewa diterima”.' : ''))
  }

  const depositChanged = form.deposit !== lease.deposit_amount
  const depositPayment = editableDeposit(base)
  const gotDeposit = depositPayment ? (form.depositReceived ?? depositPayment.amount) : base.depositReceived
  const gotDepositChanged = depositPayment !== null && gotDeposit !== depositPayment.amount
  if (gotDepositChanged && gotDeposit <= 0) {
    errors.push('Deposit diterima harus lebih dari 0. Bila uangnya tidak ada, minta pemilik menghapus pembayarannya.')
  } else if (gotDepositChanged && gotDeposit < base.depositUsed) {
    errors.push(`Deposit yang sudah dipakai atau dikembalikan (${formatRupiah(base.depositUsed)}) lebih besar dari jumlah ini.`)
  }
  if (depositChanged && form.deposit < 0) errors.push('Deposit tidak boleh negatif.')
  const typedChange = startChanged || checkoutChanged || totalChanged || depositChanged || receivedChanged || gotDepositChanged
  const depositDiffers = (depositChanged || gotDepositChanged) && form.deposit !== gotDeposit

  // ----- the list the person reads before saving -----
  const changes: CorrectionChange[] = []
  const change = (key: CorrectionKey, label: string, from: string, to: string) => changes.push({ key, label, from, to })
  if (startChanged) change('start', 'Tanggal masuk', formatDate(lease.start_date), formatDate(startDate))
  if (checkoutChanged) change('checkout', 'Tanggal keluar', formatDate(oldCheckout), formatDate(checkoutDate))
  if (totalChanged) change('total', 'Total sewa', formatRupiah(invoice.total_amount), formatRupiah(form.total))
  if (addonsChanged) change('addons', 'Biaya tambahan di tagihan', formatRupiah(invoice.addons_amount), formatRupiah(addonsAmount))
  if (priceChanged) change('price', `Harga per ${unit}`, formatRupiah(lease.price_per_period), formatRupiah(price))
  if (depositChanged) change('deposit', 'Deposit disepakati', formatRupiah(lease.deposit_amount), formatRupiah(form.deposit))
  if (receivedChanged) change('received', 'Uang sewa diterima', formatRupiah(payment.amount), formatRupiah(received!))
  if (gotDepositChanged) change('depositReceived', 'Deposit diterima', formatRupiah(depositPayment.amount), formatRupiah(gotDeposit))
  // what an unfinished correction left is put right with the next one, and named; alone it is no change anybody typed
  if (!typedChange) changes.length = 0
  else if (unfinished && !billMoves && newQuantity !== null) change('quantity', `Jumlah ${unit} di tagihan`, String(invoice.quantity), String(newQuantity))

  let invoicePatch: CorrectionPlan['invoicePatch'] = null
  if (invoice && (totalChanged || billMoves || (newQuantity !== null && typedChange))) {
    // SPEC 7.38: moved dates also set how many nights / weeks / months the invoice says (bonus periods included), so
    // its label and picture show the right number; dates that are no whole number of periods leave it as it was
    const periods = sameUnit ? newQuantity : billMoves ? wholePeriods(movedStart, periodStart, endDate, invoicePeriodType(invoice, lease)) : null
    const refigured = totalChanged || bonusDropped || addonsChanged
    invoicePatch = {
      base_amount: refigured ? form.total - fees + discount : invoice.base_amount,
      discount_amount: refigured ? discount : invoice.discount_amount,
      ...(addonsChanged ? { addons_amount: addonsAmount } : {}),
      ...(billMoves ? { period_end: endDate } : {}),
      ...(periods !== null && periods !== invoice.quantity ? { quantity: periods } : {}),
    }
  }

  // ----- questions -----
  let warnings: StayWarning[] = []
  if (startChanged || checkoutChanged || totalChanged) {
    const previousEnd = active ? lease.end_date : lastNightISO(oldCheckout)
    const previousRent = invoice && sameUnit ? invoice.total_amount - feesBefore : null
    warnings = stayWarnings({
      mode: 'correction',
      periodType: type,
      startDate,
      endDate,
      quantity: paidPeriods,
      pricePerPeriod: price,
      expectedPrice,
      total: sameUnit ? newRent : null,
      fees,
      discount: oneOff,
      partial,
      standardRate: ctx.standardRate,
      today: ctx.today,
      previous: { startDate: lease.start_date, endDate: previousEnd, pricePerPeriod: priceBefore, total: previousRent },
      leaseStatus: lease.status,
    })
  }
  // money typed apart from the total: a slip of a zero in it changes no price and no date
  const add = (w: StayWarning | null) => void (w && warnings.push(w))
  // an amount that closes the bill, or a deposit received as agreed, explains itself
  if (totalChanged && !sameUnit) add(shiftWarning('price_shift', 'Total sewa', invoice.total_amount, form.total))
  if (unbilled > 0) {
    add({ code: 'unbilled_nights', message: `Tagihan hanya sampai ${formatDate(checkoutISO(invoice!.period_end))}: ${unbilled} malam sesudahnya belum ditagih. Beri tahu pemilik.` })
  }
  if (billedAfter.length > 0) {
    const bills = billedAfter.map((i) => `${formatStay(i.period_start, i.period_end)} ${formatRupiah(i.total_amount)}`).join(', ')
    add({ code: 'billed_after_checkout', message: `Tagihan ${bills} adalah untuk malam sesudah tanggal keluar ini, dan tidak ikut berubah. Beri tahu pemilik.` })
  }
  // the check-out sheet starts on the planned day, which this correction does not move
  if (active && checkoutChanged && lease.planned_checkout_date && lease.planned_checkout_date !== checkoutDate) {
    add({
      code: 'planned_checkout',
      message: `Rencana keluar masih ${formatDate(lease.planned_checkout_date)} dan tidak ikut berubah. Saat check-out, ganti tanggalnya menjadi tanggal keluar yang benar.`,
    })
  }
  if (receivedChanged && received !== form.total) add(shiftWarning('received_shift', 'Uang sewa diterima', payment.amount, received))
  const cleared = depositClearedMessage(lease.deposit_amount, form.deposit)
  if (cleared) {
    add({ code: 'deposit_shift', message: cleared })
  } else if (depositChanged) {
    const high = depositWarning(form.deposit, ownBillOnly ? lease.price_per_period : price, type)
    add(high ?? (form.deposit !== gotDeposit ? shiftWarning('deposit_shift', 'Deposit disepakati', lease.deposit_amount, form.deposit) : null))
  }
  if (gotDepositChanged && gotDeposit !== form.deposit) add(shiftWarning('deposit_shift', 'Deposit diterima', depositPayment.amount, gotDeposit))
  const priceMessage = price !== priceBefore ? (implausiblePrice(price, ctx.standardRate, unit)?.message ?? null) : null

  const leasePatch: CorrectionPlan['leasePatch'] = {
    ...(priceChanged ? { price_per_period: price } : {}),
    ...(depositChanged ? { deposit_amount: form.deposit } : {}),
    ...(endMoves ? { end_date: endDate } : {}),
  }

  const difference = invoice ? form.total - paidAfter : 0
  let moneyText: string | null = null
  if (invoice && changes.length > 0) {
    // the line is about the rent; it must not sound as if the deposit, or nights without a bill, were settled too
    moneyText = difference === 0 && depositDiffers ? 'Tidak ada selisih uang sewa' : moneyLine(difference)
    if (unbilled > 0) moneyText = difference === 0 ? `Tidak ada selisih di tagihan, tetapi ${unbilled} malam belum ditagih` : `${moneyText}; ${unbilled} malam belum ditagih`
    // what the latest bill still owes is already in that sum: one debt, one instruction
    const named = difference === 0 || billedAfter.some((i) => i.id === invoice.id)
    if (billedAfterSum > 0) moneyText = `${named ? '' : `${moneyText}; `}Tagihan ${formatRupiah(billedAfterSum)} untuk malam sesudah tanggal keluar masih ada: tanyakan pemilik`
  }

  return {
    checkoutDate,
    changes,
    error: errors[0] ?? null,
    moneyText,
    priceNote: ownBillOnly && totalChanged ? `Hanya tagihan ini yang berubah: harga per ${unit} yang disepakati tetap ${formatRupiah(lease.price_per_period)}` : null,
    depositText: depositDiffers ? `Deposit: disepakati ${formatRupiah(form.deposit)}, yang tercatat diterima ${formatRupiah(gotDeposit)}.` : null,
    warnings,
    priceMessage,
    newStart: startChanged ? startDate : null,
    redateEnd,
    invoicePatch,
    paymentAmount: receivedChanged ? received : null,
    depositPaymentAmount: gotDepositChanged ? gotDeposit : null,
    paymentFirst: receivedChanged && invoice !== null && form.total < paidBefore,
    leasePatch,
    newCheckout: !active && checkoutChanged ? checkoutDate : null,
  }
}

const WARNING_WORDS: Record<StayWarningCode, string> = {
  price_vs_rate: 'harga jauh dari tarif kamar',
  total_mismatch: 'total tidak cocok dengan harga dikali lama',
  long_stay: 'menginap sangat lama',
  start_past: 'tanggal masuk sudah lama lewat',
  start_future: 'tanggal masuk masih lama',
  date_shift: 'tanggal bergeser jauh',
  checkout_future: 'tanggal keluar belum tiba',
  price_shift: 'total berubah jauh',
  partial_period: 'lama menginap berubah tetapi total tetap',
  deposit_high: 'deposit sangat besar',
  deposit_low: 'deposit sangat kecil',
  deposit_shift: 'deposit berubah jauh',
  received_shift: 'uang diterima berubah jauh',
  unbilled_nights: 'ada malam yang belum ditagih',
  billed_after_checkout: 'ada tagihan sesudah tanggal keluar',
  planned_checkout: 'rencana keluar tidak sama',
}

/** What the one tick covered, in plain words for the note. */
export function skippedWarnings(plan: Pick<CorrectionPlan, 'warnings' | 'priceMessage'>): string[] {
  return [...(plan.priceMessage ? ['harga tampak salah ketik'] : []), ...plan.warnings.map((w) => WARNING_WORDS[w.code])]
}

/** The line appended to the lease notes. The audit log records who; the note says what. */
export function correctionNoteLine(changes: CorrectionChange[], skipped: string[], reason: string, today: string): string {
  const what = changes.map((c) => `${c.label.toLowerCase()} ${c.from} → ${c.to}`).join(', ')
  const why = reason.trim().replace(/\s+/g, ' ')
  return (
    `Koreksi ${formatDate(today)}: ${what}` +
    (skipped.length > 0 ? `; peringatan dilewati: ${skipped.join(', ')}` : '') +
    (why ? `; alasan: ${why}` : '')
  )
}

/** SPEC 7.37.3: the recorded money stays counted, so a second check-in of the same guest records the same cash again */
export const REENTRY_MONEY_MESSAGE = 'Kalau check-in ini dimasukkan lagi, beri tahu pemilik: uangnya akan tercatat dua kali.'

/** SPEC 7.38: what is said after a check-in was cancelled; the money recorded stays. */
export function cancelledText(amountKept: number, waitlist: { reopened?: string[]; reopenFailed?: boolean } = {}): string {
  const money = amountKept > 0 ? `Sewa dibatalkan. Uang ${formatRupiah(amountKept)} yang sudah tercatat tetap ada; pemilik akan memeriksanya. ${REENTRY_MONEY_MESSAGE}` : 'Sewa dibatalkan. Tidak ada uang yang tercatat.'
  if (waitlist.reopenFailed) return `${money} Daftar tunggu belum diperbarui: tunjukkan ke pemilik.`
  return waitlist.reopened?.length ? `${money} ${waitlist.reopened.join(', ')} kembali ke daftar tunggu.` : money
}

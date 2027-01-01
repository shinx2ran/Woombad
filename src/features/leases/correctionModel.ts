/**
 * 'Koreksi harga / tanggal' (SPEC 7.37): what a correction of a saved stay changes, what it means for the money and
 * what has to be written. Pure (no I/O): the dialog previews with it and useLeaseActions.correctLease writes the same
 * plan, rebuilt from the same snapshot.
 *
 * Only the LATEST non-void rent invoice is corrected; earlier ones are never re-priced. Dates follow SPEC 7.3: stored
 * ends are last nights, the fields show check-out days.
 *
 * Worked by hand: a daily stay of 17–20 Okt (3 nights, Rp 450.000 = 3 x 150.000, paid Rp 450.000). The guest really
 * left on 21 Okt and the price was Rp 600.000. The new last night is 20 Okt, so the invoice now covers 4 nights:
 * price per night = 600.000 / 4 = 150.000, the invoice's base = 600.000 - 0 add-ons - 0 extra + 0 discount = 600.000,
 * paid stays 450.000, so 600.000 - 450.000 = 150.000 is 'Kurang bayar'.
 */
import type { Invoice, Lease, Payment, PeriodType, Tenant } from '../../types/db'
import { PERIOD_UNIT_LABEL } from '../../types/db'
import { activeInvoicesSorted, invoicePeriodType } from '../../domain/billing'
import { guardedNights, overlappingLease } from '../../domain/occupancy'
import { periodBounds, periodsToCover } from '../../domain/period'
import { implausiblePrice } from '../../domain/priceCheck'
import { stayWarnings, type StayWarning, type StayWarningCode } from '../../domain/stayCheck'
import { checkoutISO, formatDate, formatRupiah, lastNightISO } from '../../lib/format'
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
  /** uang jaminan recorded as received for the lease */
  depositReceived: number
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
  reason: string
}

export type CorrectionKey = 'start' | 'checkout' | 'total' | 'price' | 'deposit' | 'received'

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
  /** set when the agreed deposit changes and differs from what was received */
  depositText: string | null
  warnings: StayWarning[]
  /** implausiblePrice's question about the new price per period */
  priceMessage: string | null
  /** the new start date, saved through redateLease; null = unchanged */
  newStart: string | null
  /** the latest invoice's new amounts, last night and number of periods; null = the invoice is not touched */
  invoicePatch: { base_amount: number; discount_amount: number; period_end?: string; quantity?: number } | null
  /** the new amount of the one rent payment; null = unchanged */
  paymentAmount: number | null
  /** lower the payment before the invoice: the database refuses a total below what is recorded as paid */
  paymentFirst: boolean
  leasePatch: { price_per_period?: number; deposit_amount?: number; end_date?: string }
  /** ended lease: the corrected check-out day (revise_checkout) */
  newCheckout: string | null
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function correctionBase(lease: Lease, invoices: Invoice[], payments: Payment[]): CorrectionBase {
  const own = invoices.filter((i) => i.lease_id === lease.id)
  const rent = activeInvoicesSorted(own)
  const invoice = rent.length > 0 ? rent[rent.length - 1] : null
  return {
    lease,
    invoices: own,
    invoice,
    rentCount: rent.length,
    payments: invoice
      ? payments.filter((p) => p.invoice_id === invoice.id && p.kind === 'rent').sort((a, b) => a.paid_at.localeCompare(b.paid_at) || a.created_at.localeCompare(b.created_at))
      : [],
    depositReceived: payments.filter((p) => p.lease_id === lease.id && p.kind === 'deposit').reduce((sum, p) => sum + p.amount, 0),
  }
}

/**
 * True when fresh rows no longer match the snapshot the person is correcting (another phone): the lease's dates,
 * status, room, type, price or deposit; the lease's invoices; the latest invoice's amounts; or its payments. Saving
 * then would overwrite a change nobody saw here, so nothing is written.
 */
export function correctionDataChanged(base: CorrectionBase, lease: Lease, invoices: Invoice[], payments: Payment[]): boolean {
  if (redateDataChanged(base.lease, base.invoices, lease, invoices)) return true
  const leaseKeys = ['price_per_period', 'deposit_amount', 'checkout_date'] as const
  if (leaseKeys.some((k) => (base.lease[k] ?? null) !== (lease[k] ?? null))) return true
  const fresh = correctionBase(lease, invoices, payments)
  const amounts = ['id', 'quantity', 'base_amount', 'addons_amount', 'extra_amount', 'discount_amount', 'total_amount'] as const
  if (amounts.some((k) => base.invoice?.[k] !== fresh.invoice?.[k])) return true
  const money = (rows: Payment[]) => rows.map((p) => `${p.id}:${p.amount}`).sort().join()
  return money(base.payments) !== money(fresh.payments)
}

/** The one rent payment whose amount can be corrected here: 'potong jaminan' keeps its amount (SPEC 7.5). */
export function editablePayment(base: CorrectionBase): Payment | null {
  const [only, ...more] = base.payments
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
    reason: '',
  }
}

/** n when [start, lastNight] is exactly n whole periods, else null. */
function wholePeriods(start: string, lastNight: string, type: PeriodType): number | null {
  if (lastNight < start) return null
  const n = periodsToCover(start, lastNight, type)
  return periodBounds(start, type, 0, n).end === lastNight ? n : null
}

/** Free periods of an invoice (SPEC 7.4: the discount is price x bonus periods); 0 for any other discount. */
function bonusPeriods(invoice: Invoice, lease: Lease): number {
  const price = lease.price_per_period
  if (invoice.discount_amount <= 0 || price <= 0 || invoice.discount_amount % price !== 0) return 0
  const n = invoice.discount_amount / price
  return n < invoice.quantity ? n : 0
}

export function moneyLine(difference: number): string {
  if (difference > 0) return `Kurang bayar ${formatRupiah(difference)}: tagih ke penyewa`
  if (difference < 0) return `Lebih bayar ${formatRupiah(-difference)}: kembalikan atau catat sebagai titipan`
  return 'Tidak ada selisih uang'
}

export function belowPaidMessage(total: number, paid: number): string {
  return `Belum bisa disimpan: total sewa ${formatRupiah(total)} lebih kecil dari uang sewa yang tercatat diterima ${formatRupiah(paid)}.`
}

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
  if (startChanged) {
    redate = planLeaseRedate(lease, base.invoices, startDate, { leases: ctx.leases, tenants: ctx.tenants })
    if (redate.error) errors.push(redate.error)
  }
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
  /** the last night differs from where a redate alone would leave it */
  const endMoves = active && endDate !== plannedEnd
  if (endMoves && endDate < movedStart) errors.push('Tanggal keluar harus sesudah tanggal masuk.')
  if (!active && checkoutChanged && checkoutDate < lease.start_date) errors.push('Tanggal keluar tidak boleh sebelum tanggal masuk.')

  const periodStart = moved?.period_start ?? invoice?.period_start ?? movedStart
  const periodEndBefore = moved?.period_end ?? invoice?.period_end ?? plannedEnd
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

  // ----- the latest invoice and the price per period -----
  const totalChanged = invoice !== null && form.total !== invoice.total_amount
  const sameUnit = invoice !== null && invoicePeriodType(invoice, lease) === type
  /** periods the invoice pays for after the correction (bonus periods left out) */
  let paidPeriods: number | null = null
  let bonus = 0
  if (invoice && sameUnit) {
    bonus = bonusPeriods(invoice, lease)
    const newPeriodEnd = (active ? endMoves : checkoutChanged) ? endDate : periodEndBefore
    // counted from the dates when they are whole periods: a correction made before SPEC 7.38 moved the end but not
    // `quantity`. A few extra days of a month are not another month: `quantity` then.
    const whole = wholePeriods(periodStart, newPeriodEnd, type)
    paidPeriods = Math.max(1, (whole ?? invoice.quantity) - bonus)
  }

  /** the rent part of an invoice total: add-ons, electricity and fines are not part of the price per period */
  const fees = invoice ? invoice.addons_amount + invoice.extra_amount : 0
  const newRent = invoice ? form.total - fees : null
  let price = lease.price_per_period
  let discount = invoice?.discount_amount ?? 0
  if (totalChanged) {
    if (form.total <= 0) errors.push('Total sewa harus lebih dari 0.')
    else if (fees > 0 && form.total <= fees) errors.push(`Total sewa harus lebih besar dari biaya tambahan di tagihan ini (${formatRupiah(fees)}).`)
    else if (paidPeriods !== null) {
      price = Math.round(newRent! / paidPeriods)
      if (bonus > 0) discount = price * bonus
    }
  }
  const priceChanged = price !== lease.price_per_period

  let invoicePatch: CorrectionPlan['invoicePatch'] = null
  if (invoice && (totalChanged || endMoves)) {
    // SPEC 7.38: moved dates also set how many nights / weeks / months the invoice says (bonus periods included), so
    // its label and picture show the right number; dates that are no whole number of periods leave it as it was
    const periods = endMoves ? wholePeriods(periodStart, endDate, invoicePeriodType(invoice, lease)) : null
    invoicePatch = {
      base_amount: totalChanged ? form.total - fees + discount : invoice.base_amount,
      discount_amount: totalChanged ? discount : invoice.discount_amount,
      ...(endMoves ? { period_end: endDate } : {}),
      ...(periods !== null && periods !== invoice.quantity ? { quantity: periods } : {}),
    }
  }

  // ----- money received -----
  const payment = editablePayment(base)
  const received = payment ? (form.received ?? payment.amount) : null
  const receivedChanged = payment !== null && received !== payment.amount
  if (receivedChanged && (received === null || received <= 0)) {
    errors.push('Uang sewa diterima harus lebih dari 0. Bila uangnya tidak ada, minta pemilik menghapus pembayarannya.')
  }
  const paidBefore = base.payments.reduce((sum, p) => sum + p.amount, 0)
  const paidAfter = receivedChanged ? paidBefore - payment!.amount + received! : paidBefore
  if (invoice && (totalChanged || receivedChanged) && paidAfter > form.total) errors.push(belowPaidMessage(form.total, paidAfter))

  const depositChanged = form.deposit !== lease.deposit_amount

  // ----- the list the person reads before saving -----
  const changes: CorrectionChange[] = []
  const change = (key: CorrectionKey, label: string, from: string, to: string) => changes.push({ key, label, from, to })
  if (startChanged) change('start', 'Tanggal masuk', formatDate(lease.start_date), formatDate(startDate))
  if (checkoutChanged) change('checkout', 'Tanggal keluar', formatDate(oldCheckout), formatDate(checkoutDate))
  if (totalChanged) change('total', 'Total sewa', formatRupiah(invoice.total_amount), formatRupiah(form.total))
  if (priceChanged) change('price', `Harga per ${unit}`, formatRupiah(lease.price_per_period), formatRupiah(price))
  if (depositChanged) change('deposit', 'Deposit disepakati', formatRupiah(lease.deposit_amount), formatRupiah(form.deposit))
  if (receivedChanged) change('received', 'Uang sewa diterima', formatRupiah(payment.amount), formatRupiah(received!))

  // ----- questions -----
  let warnings: StayWarning[] = []
  if (startChanged || checkoutChanged || totalChanged) {
    const previousEnd = active ? lease.end_date : lastNightISO(oldCheckout)
    const previousRent = invoice && sameUnit ? invoice.total_amount - fees : null
    warnings = stayWarnings({
      mode: 'correction',
      periodType: type,
      startDate,
      endDate,
      quantity: paidPeriods,
      pricePerPeriod: price,
      total: sameUnit ? newRent : null,
      standardRate: ctx.standardRate,
      today: ctx.today,
      previous: { startDate: lease.start_date, endDate: previousEnd, pricePerPeriod: lease.price_per_period, total: previousRent },
      leaseStatus: lease.status,
    })
  }
  const priceMessage = priceChanged ? (implausiblePrice(price, ctx.standardRate, unit)?.message ?? null) : null

  const leasePatch: CorrectionPlan['leasePatch'] = {
    ...(priceChanged ? { price_per_period: price } : {}),
    ...(depositChanged ? { deposit_amount: form.deposit } : {}),
    ...(endMoves ? { end_date: endDate } : {}),
  }

  return {
    checkoutDate,
    changes,
    error: errors[0] ?? null,
    moneyText: invoice && changes.length > 0 ? moneyLine(form.total - paidAfter) : null,
    depositText:
      depositChanged && form.deposit !== base.depositReceived
        ? `Deposit: disepakati ${formatRupiah(form.deposit)}, yang tercatat diterima ${formatRupiah(base.depositReceived)}.`
        : null,
    warnings,
    priceMessage,
    newStart: startChanged ? startDate : null,
    invoicePatch,
    paymentAmount: receivedChanged ? received : null,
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

/** SPEC 7.38: what is said after a check-in was cancelled; the money recorded stays. */
export function cancelledText(amountKept: number): string {
  return amountKept > 0 ? `Sewa dibatalkan. Uang ${formatRupiah(amountKept)} yang sudah tercatat tetap ada; pemilik akan memeriksanya.` : 'Sewa dibatalkan. Tidak ada uang yang tercatat.'
}

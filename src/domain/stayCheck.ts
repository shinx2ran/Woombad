/**
 * The warnings a form shows before saving a check-in or a correction of price / dates / money. A warning never refuses
 * anything: the form asks the person to tick that they checked. Typo-sized prices stay with implausiblePrice
 * (SPEC 7.14); these are the smaller, plausible-looking slips. The thresholds come from the owner's real data, where
 * prices ran 0,82x to 1,67x the room rate and the longest daily stay was 15 nights.
 *
 * Dates are 'YYYY-MM-DD' and endDate is the LAST NIGHT (SPEC 7.3); messages show it as the check-out day. Nothing
 * here reads the clock: `today` is an argument.
 */
import { formatCheckout, formatDate, formatRupiah } from '../lib/format'
import { PERIOD_TYPE_LABEL, PERIOD_UNIT_LABEL, REFUND_CATEGORIES, type ExpenseCategory, type LeaseStatus, type PeriodType } from '../types/db'
import { addDaysISO, daysBetween, parseISODate, periodsToCover } from './period'
import { implausiblePrice } from './priceCheck'

/** price per period below this share of the room's rate is questioned (exactly 75 % passes) */
export const RATE_LOW_SHARE = 0.75
/** price per period above this multiple of the room's rate is questioned (exactly 175 % passes) */
export const RATE_HIGH_MULTIPLE = 1.75
/** a total for whole weeks or months and a few days: above this multiple of the price for that time it is questioned */
export const PARTIAL_HIGH_MULTIPLE = 1.25
/** days the price of one period is shared over, for the days left over */
const PERIOD_DAYS: Readonly<Record<PeriodType, number>> = { daily: 1, weekly: 7, monthly: 30 }
/** a longer stay than this, per period type, is questioned */
export const LONG_STAY_MAX: Readonly<Record<PeriodType, number>> = { daily: 14, weekly: 8, monthly: 24 }
/** a new check-in dated more than this many days before today is questioned */
export const START_PAST_DAYS = 3
/** a new check-in dated more than this many days after today is questioned */
export const START_FUTURE_DAYS = 30
/** a correction that moves the check-in or the check-out by more than this many days is questioned */
export const DATE_SHIFT_DAYS = 7
/** a corrected total below this share of the previous one is questioned (exactly half passes) */
export const TOTAL_SHIFT_LOW_SHARE = 0.5
/** a corrected total above this multiple of the previous one is questioned (exactly double passes) */
export const TOTAL_SHIFT_HIGH_MULTIPLE = 2

/** an agreed deposit above this many periods' price is questioned (a zero too many); exactly as much passes */
export const DEPOSIT_HIGH_PERIODS: Readonly<Record<PeriodType, number>> = { daily: 3, weekly: 1, monthly: 1 }
/** an agreed deposit below this (and above 0) is questioned (a zero too few); for a week or a month exactly this too */
export const DEPOSIT_LOW = 50_000
/** an expense above this is questioned (an ordinary Rp 200.000 with a zero too many); exactly this passes */
export const EXPENSE_HIGH = 1_000_000
/** … wages, and money given back to a tenant (which has its own limit, what was received), only above this */
export const EXPENSE_HIGH_WAGES = 5_000_000
/** an expense below this (and above 0) is questioned (a zero too few) */
export const EXPENSE_LOW = 5_000

/** a check-out, payment or expense dated more than this many days after today is questioned (SPEC 7.38) */
export const ENTRY_FUTURE_DAYS = 3
/** … or more than this many days before it: a month or a year typed wrong */
export const ENTRY_PAST_DAYS = 60
/**
 * … for money received already after a week (as Ubah pembayaran): a wrong month takes it out of today's cash count. For a
 * check-out too: a month too early gives up nights that were paid
 */
export const PAYMENT_PAST_DAYS = 7
/** a biaya tambahan of this or more is questioned: an ordinary Rp 50.000 with a zero too many */
export const CHARGE_HIGH = 500_000
/** … and one below this (above 0) too: the same amount with a zero too few */
export const CHARGE_LOW = 10_000
/** a payment of this share of the rest of the bill, or less, is questioned (a zero too few) */
export const PAYMENT_LOW_SHARE = 0.1

export type StayWarningCode =
  | 'price_vs_rate'
  | 'total_mismatch'
  | 'long_stay'
  | 'start_past'
  | 'start_future'
  | 'date_shift'
  | 'checkout_future'
  | 'price_shift'
  | 'partial_period'
  | 'deposit_high'
  | 'deposit_low'
  | 'deposit_shift'
  | 'received_shift'
  | 'unbilled_nights'
  | 'billed_after_checkout'
  | 'planned_checkout'

export interface StayWarning {
  code: StayWarningCode
  message: string
}

/** The saved values a correction starts from. */
export interface StayPrevious {
  startDate: string
  /** last night */
  endDate: string
  pricePerPeriod: number
  total: number | null
}

export interface StayCheckInput {
  mode: 'checkin' | 'correction'
  periodType: PeriodType
  /** check-in day */
  startDate: string
  /** last night; for an ended lease being corrected: the night before its (new) check-out day */
  endDate: string
  /**
   * nights / weeks / months that `total` pays for, when the caller has it (pass the paid periods for a stay with bonus
   * periods); otherwise counted from the dates
   */
  quantity?: number | null
  pricePerPeriod: number
  /** the price the total is held against when that is not pricePerPeriod: the one before an earlier correction */
  expectedPrice?: number
  /** money for the whole stay; null when the form has no total to compare */
  total: number | null
  /**
   * add-ons and extra charges of the same bill, left out of `total` and of previous.total (they are no part of the
   * price); the messages add them, so they quote the amount the field shows. Default 0
   */
  fees?: number
  /** a one-off discount already taken off `total` (not the price of bonus periods); default 0 */
  discount?: number
  /**
   * the billed stay is no whole number of periods (1 bulan 3 hari): quantity x price says nothing about its total.
   * `moved`: this correction made it so, or changed it. `free`: how many of the periods are bonus periods
   */
  partial?: { periods: number; days: number; moved: boolean; free?: number } | null
  /** the agreed deposit, when the form asks it */
  deposit?: number | null
  /** the room's rate for this period type, null when unset */
  standardRate: number | null
  today: string
  /** correction mode only */
  previous?: StayPrevious | null
  /** correction mode only: status of the lease being corrected */
  leaseStatus?: LeaseStatus | null
}

const positive = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

function validDate(iso: string | null | undefined): iso is string {
  if (!iso) return false
  try {
    parseISODate(iso)
    return true
  } catch {
    return false
  }
}

/** The caller's quantity, else the periods the dates cover; null when neither is usable. */
function stayQuantity({ quantity, startDate, endDate, periodType }: StayCheckInput): number | null {
  if (quantity != null) return Number.isInteger(quantity) && quantity >= 1 ? quantity : null
  if (!validDate(startDate) || !validDate(endDate) || daysBetween(startDate, endDate) < 0) return null
  return periodsToCover(startDate, endDate.slice(0, 10), periodType)
}

function longStayMessage(periodType: PeriodType, quantity: number): string {
  const stay = `Sewa ${PERIOD_TYPE_LABEL[periodType].toLowerCase()} ${quantity} ${PERIOD_UNIT_LABEL[periodType]}.`
  if (periodType === 'daily') return `${stay} Mungkin seharusnya mingguan atau bulanan?`
  if (periodType === 'weekly') return `${stay} Mungkin seharusnya bulanan?`
  return `${stay} Tanggalnya sudah benar?`
}

/** Which of the check-in and check-out moved too far, old and new: one sentence, or null. */
function dateShiftMessage(input: StayCheckInput, previous: StayPrevious): string | null {
  const moved = (from: string, to: string) => validDate(from) && validDate(to) && Math.abs(daysBetween(from, to)) > DATE_SHIFT_DAYS
  const parts: string[] = []
  if (moved(previous.startDate, input.startDate)) {
    parts.push(`check-in berubah dari ${formatDate(previous.startDate)} ke ${formatDate(input.startDate)}`)
  }
  if (moved(previous.endDate, input.endDate)) {
    parts.push(`check-out berubah dari ${formatCheckout(previous.endDate)} ke ${formatCheckout(input.endDate)}`)
  }
  return parts.length > 0 ? `Tanggal ${parts.join(', dan ')}. Sudah benar?` : null
}

/**
 * The warning for the one date of a check-out, payment, expense or charge to be paid later ('biaya'); null when it looks
 * ordinary or is not a date. A payment after today is no question: its form refuses it.
 */
export function entryDateWarning(what: 'check-out' | 'bayar' | 'pengeluaran' | 'biaya', date: string, today: string): string | null {
  if (!validDate(date) || !validDate(today)) return null
  const ahead = daysBetween(today, date)
  if (what !== 'bayar' && ahead > ENTRY_FUTURE_DAYS) return `Tanggal ${what} ${formatDate(date)} masih ${ahead} hari lagi. Sudah benar?`
  if (ahead < -(what === 'bayar' || what === 'check-out' ? PAYMENT_PAST_DAYS : ENTRY_PAST_DAYS)) return `Tanggal ${what} ${formatDate(date)} sudah ${-ahead} hari yang lalu. Sudah benar?`
  return null
}

/** Every warning that applies, in the order of StayWarningCode. Missing or invalid values raise none. */
export function stayWarnings(input: StayCheckInput): StayWarning[] {
  const { mode, periodType, startDate, endDate, pricePerPeriod, total, standardRate, today, discount = 0, fees = 0, partial } = input
  const { expectedPrice = pricePerPeriod } = input
  const unit = PERIOD_UNIT_LABEL[periodType]
  const quantity = stayQuantity(input)
  const warnings: StayWarning[] = []
  const warn = (code: StayWarningCode, message: string) => warnings.push({ code, message })

  if (positive(pricePerPeriod) && positive(standardRate) && !implausiblePrice(pricePerPeriod, standardRate, unit)) {
    if (pricePerPeriod < standardRate * RATE_LOW_SHARE || pricePerPeriod > standardRate * RATE_HIGH_MULTIPLE) {
      warn('price_vs_rate', `Tarif kamar ini ${formatRupiah(standardRate)} / ${unit}, Anda mengisi ${formatRupiah(pricePerPeriod)} / ${unit}.`)
    }
  }

  // a price per period rounded from the total is off by at most half a rupiah per period
  if (!partial && quantity !== null && positive(expectedPrice) && positive(total) && Math.abs(total + discount - quantity * expectedPrice) > quantity) {
    const less = discount > 0 ? ` dikurangi diskon ${formatRupiah(discount)}` : ''
    const plus = fees > 0 ? ` ditambah biaya lain ${formatRupiah(fees)}` : ''
    warn(
      'total_mismatch',
      `${quantity} ${unit} × ${formatRupiah(expectedPrice)}${less}${plus} = ${formatRupiah(quantity * expectedPrice - discount + fees)}, Anda mengisi ${formatRupiah(total + fees)}.`,
    )
  }

  if (quantity !== null && quantity > LONG_STAY_MAX[periodType]) warn('long_stay', longStayMessage(periodType, quantity))

  if (mode === 'checkin') {
    if (validDate(startDate) && validDate(today)) {
      const ahead = daysBetween(today, startDate)
      if (ahead < -START_PAST_DAYS) {
        warn('start_past', `Tanggal check-in ${formatDate(startDate)} sudah ${-ahead} hari yang lalu. Sudah benar?`)
      } else if (ahead > START_FUTURE_DAYS) {
        warn('start_future', `Tanggal check-in ${formatDate(startDate)} masih ${ahead} hari lagi. Sudah benar?`)
      }
    }
    const deposit = depositWarning(input.deposit, pricePerPeriod, periodType)
    return deposit ? [...warnings, deposit] : warnings
  }

  const previous = input.previous
  if (previous) {
    const message = dateShiftMessage(input, previous)
    if (message) warn('date_shift', message)
  }

  // only a check-out day this correction sets: one already saved ahead of today is not asked about again
  if (input.leaseStatus === 'ended' && validDate(endDate) && validDate(today) && endDate.slice(0, 10) !== previous?.endDate.slice(0, 10)) {
    if (daysBetween(today, addDaysISO(endDate, 1)) > 0) {
      warn('checkout_future', `Sewa ini sudah selesai, tetapi tanggal check-out ${formatCheckout(endDate)} belum tiba. Sudah benar?`)
    }
  }

  const before = previous?.total
  if (positive(total) && positive(before) && (total < before * TOTAL_SHIFT_LOW_SHARE || total > before * TOTAL_SHIFT_HIGH_MULTIPLE)) {
    warn('price_shift', `Total berubah dari ${formatRupiah(before + fees)} menjadi ${formatRupiah(total + fees)}. Sudah benar?`)
  }

  if (partial && positive(total)) {
    const length = [partial.periods > 0 ? `${partial.periods} ${unit}` : '', partial.days > 0 ? `${partial.days} hari` : ''].filter(Boolean).join(' ')
    if (total === before) {
      if (partial.moved) warn('partial_period', `Lama menginap di tagihan menjadi ${length}, tetapi totalnya masih ${formatRupiah(total + fees)}. Sudah benar?`)
    } else if (positive(pricePerPeriod) && !warnings.some((w) => w.code === 'price_shift')) {
      // the extra days at their share of the price; days at a dearer price per night fit within PARTIAL_HIGH_MULTIPLE
      const whole = Math.max(0, partial.periods - (partial.free ?? 0)) * pricePerPeriod
      const expected = whole + Math.round((pricePerPeriod * partial.days) / PERIOD_DAYS[periodType])
      const rent = total + discount
      if (rent < whole || rent < expected * RATE_LOW_SHARE || rent > expected * PARTIAL_HIGH_MULTIPLE) {
        warn('total_mismatch', `${length} dengan harga ${formatRupiah(pricePerPeriod)} / ${unit} kira-kira ${formatRupiah(expected - discount + fees)}, Anda mengisi ${formatRupiah(total + fees)}. Sudah benar?`)
      }
    }
  }

  return warnings
}

/** A deposit that looks like a slip of a zero: more than DEPOSIT_HIGH_PERIODS of rent, or only a few thousand. */
export function depositWarning(deposit: number | null | undefined, pricePerPeriod: number, periodType: PeriodType): StayWarning | null {
  if (!positive(deposit)) return null
  if (positive(pricePerPeriod) && deposit > pricePerPeriod * DEPOSIT_HIGH_PERIODS[periodType]) {
    return { code: 'deposit_high', message: `Deposit ${formatRupiah(deposit)} besar sekali dibanding harga sewa ${formatRupiah(pricePerPeriod)} / ${PERIOD_UNIT_LABEL[periodType]}. Kelebihan angka nol?` }
  }
  if (deposit < DEPOSIT_LOW || (deposit === DEPOSIT_LOW && periodType !== 'daily')) return { code: 'deposit_low', message: `Deposit ${formatRupiah(deposit)} sangat kecil. Kurang angka nol?` }
  return null
}

/** Deposit money being recorded: against what was agreed and is still missing, else (nothing agreed) against the rent. */
export function depositReceivedWarning(v: { amount: number; agreed: number; received: number; pricePerPeriod: number; periodType: PeriodType }): string | null {
  if (!positive(v.amount)) return null
  const after = v.received + v.amount
  if (!positive(v.agreed)) return depositWarning(after, v.pricePerPeriod, v.periodType)?.message ?? null
  if (after > v.agreed) return `Deposit yang disepakati ${formatRupiah(v.agreed)}, tetapi yang diterima menjadi ${formatRupiah(after)}. Kelebihan angka nol?`
  const missing = v.agreed - v.received
  if (v.amount < missing * TOTAL_SHIFT_LOW_SHARE) return `Deposit yang belum diterima ${formatRupiah(missing)}, Anda mengisi ${formatRupiah(v.amount)}. Kurang angka nol?`
  return null
}

/** the agreed deposit taken down to nothing; null for any other change */
export const depositClearedMessage = (from: number, to: number): string | null =>
  from > 0 && to === 0 ? `Deposit disepakati berubah dari ${formatRupiah(from)} menjadi Rp 0. Sudah benar?` : null

/** An expense far above, or far below, what the kos buys from day to day. */
export function expenseAmountWarning(amount: number, category: ExpenseCategory = 'other'): string | null {
  const high = category === 'wages' || REFUND_CATEGORIES.includes(category) ? EXPENSE_HIGH_WAGES : EXPENSE_HIGH
  if (amount > high) return `Pengeluaran ${formatRupiah(amount)} besar sekali. Kelebihan angka nol?`
  return positive(amount) && amount < EXPENSE_LOW ? `Pengeluaran ${formatRupiah(amount)} sangat kecil. Kurang angka nol?` : null
}

/** A biaya tambahan far above, or far below, what a late check-out or a lost key costs. */
export function chargeAmountWarning(amount: number): string | null {
  if (amount >= CHARGE_HIGH) return `Biaya tambahan ${formatRupiah(amount)} besar sekali. Kelebihan angka nol?`
  return positive(amount) && amount < CHARGE_LOW ? `Biaya tambahan ${formatRupiah(amount)} sangat kecil. Kurang angka nol?` : null
}

/** A payment of a tenth or less of what is still owed: a part payment is rarely that small, a missing zero often is. */
export function paymentLowWarning(amount: number, outstanding: number, owed = 'Sisa tagihan'): string | null {
  if (!positive(amount) || !positive(outstanding) || amount > outstanding * PAYMENT_LOW_SHARE) return null
  return `${owed} ${formatRupiah(outstanding)}, Anda mengisi ${formatRupiah(amount)}. Kurang angka nol?`
}

/** A corrected amount (money received, deposit) far from the saved one: below half or above double, as for the total. */
export function shiftWarning(code: 'deposit_shift' | 'received_shift' | 'price_shift', label: string, before: number | null, after: number | null): StayWarning | null {
  if (!positive(before) || !positive(after)) return null
  if (after >= before * TOTAL_SHIFT_LOW_SHARE && after <= before * TOTAL_SHIFT_HIGH_MULTIPLE) return null
  return { code, message: `${label} berubah dari ${formatRupiah(before)} menjadi ${formatRupiah(after)}. Sudah benar?` }
}

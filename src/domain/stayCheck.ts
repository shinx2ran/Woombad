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
import { PERIOD_TYPE_LABEL, PERIOD_UNIT_LABEL, type LeaseStatus, type PeriodType } from '../types/db'
import { addDaysISO, daysBetween, parseISODate, periodsToCover } from './period'
import { implausiblePrice } from './priceCheck'

/** price per period below this share of the room's rate is questioned (exactly 75 % passes) */
export const RATE_LOW_SHARE = 0.75
/** price per period above this multiple of the room's rate is questioned (exactly 175 % passes) */
export const RATE_HIGH_MULTIPLE = 1.75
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

export type StayWarningCode =
  | 'price_vs_rate'
  | 'total_mismatch'
  | 'long_stay'
  | 'start_past'
  | 'start_future'
  | 'date_shift'
  | 'checkout_future'
  | 'price_shift'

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
  /** money for the whole stay; null when the form has no total to compare */
  total: number | null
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

/** Every warning that applies, in the order of StayWarningCode. Missing or invalid values raise none. */
export function stayWarnings(input: StayCheckInput): StayWarning[] {
  const { mode, periodType, startDate, endDate, pricePerPeriod, total, standardRate, today } = input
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
  if (quantity !== null && positive(pricePerPeriod) && positive(total) && Math.abs(total - quantity * pricePerPeriod) > quantity) {
    warn(
      'total_mismatch',
      `${quantity} ${unit} × ${formatRupiah(pricePerPeriod)} = ${formatRupiah(quantity * pricePerPeriod)}, Anda mengisi ${formatRupiah(total)}.`,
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
    return warnings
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
    warn('price_shift', `Total berubah dari ${formatRupiah(before)} menjadi ${formatRupiah(total)}. Sudah benar?`)
  }

  return warnings
}

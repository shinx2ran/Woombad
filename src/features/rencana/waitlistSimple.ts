/**
 * Daftar tunggu for a "Hanya input" member (SPEC 7.7): the pure rules of the simple list, form and hand-over into
 * Check-in cepat. One elderly person on a phone: everything is computed and said in words, never typed. Nothing here
 * reads the clock: `today` is an argument.
 */
import { LONG_STAY_MAX } from '../../domain/stayCheck'
import { daysBetween } from '../../domain/period'
import { formatDate, formatRupiah, normalizePhone, toDateISO } from '../../lib/format'
import { GENDERS, ID_TYPES, PERIOD_TYPE_LABEL, PERIOD_UNIT_LABEL, type Gender, type IdType, type PeriodType, type WaitlistEntry } from '../../types/db'
import type { QuickCheckInSaved, QuickCheckInWaitlist } from '../quick/QuickCheckInModal'
import { nameWords } from '../quick/quickCheckIn'
import { SCAN_PREFILL_ORDER, type ScanPrefill } from '../scanner/types'
import { plannedStay } from './availability'
import { compactNik, waitlistStart, type WaitlistForm } from './waitlist'

/** how far the "Berapa lama?" stepper goes; well past where a stay is questioned (LONG_STAY_MAX) */
export const STEPPER_MAX: Readonly<Record<PeriodType, number>> = { daily: 60, weekly: 26, monthly: 36 }
/** a wanted day further ahead than this is questioned */
export const WANTED_AHEAD_DAYS = 180
export const ALREADY_WAITING_MESSAGE = 'Orang ini sudah ada di daftar tunggu.'

/** On "Tersimpan" after a check-in from the list (SPEC 7.38): what was received, as the normal check-in says it. */
export function checkInMoneyLine({ total, paidAmount, deposit, problem }: Pick<QuickCheckInSaved, 'total' | 'paidAmount' | 'deposit' | 'problem'>): string {
  // `paidAmount` is what was meant to be recorded: after a failed step it may not be there
  if (problem) return 'Uangnya belum tentu tercatat: periksa sewanya.'
  const rent = Math.max(0, paidAmount)
  const received = rent + (deposit?.paidNow ? deposit.amount : 0)
  const head = `Total ${formatRupiah(total ?? 0)}${received > 0 ? `, diterima ${formatRupiah(received)}` : ''}.`
  return rent > 0 ? head : `${head} Uang sewa belum diterima.`
}

/** 'Sabtu, 10 Jan'; with the year when it is not this one. */
export function dayText(iso: string, today: string): string {
  return formatDate(iso, iso.slice(0, 4) === today.slice(0, 4) ? 'EEEE, d MMM' : 'EEEE, d MMM yyyy')
}

/** The check-out day of a stay from `wanted`; null without a day (secepatnya) or with a quantity that is none. */
export function checkoutDayFor(wanted: string | null, periodType: PeriodType, quantity: number): string | null {
  return wanted ? (plannedStay(wanted, periodType, quantity)?.checkout ?? null) : null
}

/** '3 malam, keluar Selasa, 13 Jan'; only '3 malam' while the day is open. Always computed. */
export function stayText(entry: Pick<WaitlistEntry, 'wanted_from' | 'period_type' | 'quantity'>, today: string): string {
  const length = `${entry.quantity} ${PERIOD_UNIT_LABEL[entry.period_type]}`
  const out = checkoutDayFor(entry.wanted_from, entry.period_type, entry.quantity)
  return out ? `${length}, keluar ${dayText(out, today)}` : length
}

export const wantedText = (wanted: string | null, today: string) => (wanted ? dayText(wanted, today) : 'Secepatnya')

export function isOverdue(entry: Pick<WaitlistEntry, 'status' | 'wanted_from'>, today: string): boolean {
  return entry.status === 'waiting' && entry.wanted_from !== null && entry.wanted_from < today
}

/** 'Dicatat hari ini' / 'Dicatat kemarin' / 'Dicatat 5 hari lalu', by the device's calendar days. */
export function addedText(createdAt: string, today: string): string {
  const day = new Date(createdAt)
  if (Number.isNaN(day.getTime())) return ''
  const ago = daysBetween(toDateISO(day), today)
  return ago <= 0 ? 'Dicatat hari ini' : ago === 1 ? 'Dicatat kemarin' : `Dicatat ${ago} hari lalu`
}

/** '+6281234567890' -> '0812 3456 7890', as people here read a number. */
export function localPhone(phone: string): string {
  const local = phone.replace(/^\+62/, '0')
  return /^0\d+$/.test(local) ? (local.match(/\d{1,4}/g) ?? []).join(' ') : phone
}

/** Another waiting entry with the same phone number or the same NIK (`selfId` = the entry being changed). */
export function findWaitingDuplicate(entries: readonly WaitlistEntry[], form: Pick<WaitlistForm, 'phone' | 'nik'>, selfId?: string | null): WaitlistEntry | null {
  const phone = normalizePhone(form.phone)
  const nik = compactNik(form.nik)
  return (
    entries.find(
      (e) =>
        e.status === 'waiting' &&
        e.id !== selfId &&
        // a few digits are no phone number to compare
        ((phone !== null && phone.length >= 10 && normalizePhone(e.phone) === phone) || (/^\d{16}$/.test(nik) && e.nik === nik)),
    ) ?? null
  )
}

const personName = (name: string) => nameWords(name).join(' ')

/**
 * The waiting entry a check-in that did not start from the list may be for (SPEC 7.38): the same phone number or NIK,
 * else the very same name. Only ever asked: names coincide.
 */
export function findWaitingPerson(entries: readonly WaitlistEntry[], guest: { name: string; phone: string; nik: string }): WaitlistEntry | null {
  const name = personName(guest.name)
  return findWaitingDuplicate(entries, guest) ?? (name.length >= 3 ? (entries.find((e) => e.status === 'waiting' && personName(e.name) === name) ?? null) : null)
}

/** What the simple form asks to be checked before saving; nothing here refuses. */
export function waitlistWarnings(form: WaitlistForm, entries: readonly WaitlistEntry[], today: string, selfId?: string | null): string[] {
  const warnings: string[] = []
  if (!form.asap && /^\d{4}-\d{2}-\d{2}$/.test(form.wantedFrom)) {
    const ahead = daysBetween(today, form.wantedFrom)
    if (ahead < 0) warnings.push(`Tanggal masuk ${dayText(form.wantedFrom, today)} sudah lewat. Sudah benar?`)
    else if (ahead > WANTED_AHEAD_DAYS) warnings.push(`Tanggal masuk ${dayText(form.wantedFrom, today)} masih ${ahead} hari lagi. Sudah benar?`)
  }
  if (form.quantity > LONG_STAY_MAX[form.periodType]) {
    warnings.push(`Sewa ${PERIOD_TYPE_LABEL[form.periodType].toLowerCase()} ${form.quantity} ${PERIOD_UNIT_LABEL[form.periodType]}, lama sekali. Sudah benar?`)
  }
  if (findWaitingDuplicate(entries, form, selfId)) warnings.push(ALREADY_WAITING_MESSAGE)
  return warnings
}

/** The stored scan values as the scanner's contract; null when there are none. */
export function toScanPrefill(stored: Record<string, unknown> | null | undefined): ScanPrefill | null {
  if (!stored) return null
  const type = stored.id_type
  const out: ScanPrefill = { id_type: (ID_TYPES as readonly unknown[]).includes(type) ? (type as IdType) : 'ktp' }
  for (const key of SCAN_PREFILL_ORDER) {
    const value = stored[key]
    if (typeof value !== 'string' || !value) continue
    if (key !== 'gender') out[key] = value
    else if ((GENDERS as readonly string[]).includes(value)) out.gender = value as Gender
  }
  return out
}

/** What Check-in cepat starts from for an entry: a wanted day already past (or none) means today. */
export function checkInFromEntry(entry: WaitlistEntry, today: string): QuickCheckInWaitlist {
  const passed = isOverdue(entry, today)
  return {
    entryId: entry.id,
    name: entry.name,
    phone: entry.phone ? localPhone(entry.phone).replace(/ /g, '') : '',
    nik: entry.nik ?? '',
    prefill: toScanPrefill(entry.tenant_prefill),
    source: JSON.stringify([entry.name, entry.phone, entry.nik, entry.tenant_prefill, entry.wanted_from, entry.period_type, entry.quantity]),
    kind: entry.period_type,
    startDate: waitlistStart(entry, today),
    quantity: entry.quantity,
    note: passed
      ? `Dari daftar tunggu. Tanggal yang diminta (${dayText(entry.wanted_from!, today)}) sudah lewat, jadi diisi hari ini.`
      : 'Dari daftar tunggu. Periksa isinya sebelum disimpan.',
  }
}

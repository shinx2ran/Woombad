/**
 * Check-in cepat (SPEC 7.4): a walk-in guest in a few fields (name, how long, the total). It writes the same rows in
 * the same order as the Sewa baru wizard (NewLeasePage.save): tenant (if new) -> lease -> first invoice through
 * LeaseActions.insertFromDraft -> rent payment -> invoice status -> deposit payment. The wizard itself is untouched;
 * this is a short path into the same building blocks, so the same database rules and numbering apply.
 *
 * saveStayBooking takes any period type (a year = 12 months), any start date (a future start is a booking,
 * "Dipesan"), a DP or the full total, an agreed deposit (uang jaminan) and free bonus periods ("bayar 12 bulan, bonus
 * 1 bulan": the lease and invoice cover 13 months, the invoice discounts the bonus). Rencana check-in (SPEC 7.7) books
 * through it too; saveQuickCheckIn is that call for a daily stay paid in full or not at all.
 */
import { proofColumn } from '../proof/proofColumn'
import { deriveInvoiceStatus, type InvoiceDraftInput, type InvoiceDraft } from '../../domain/billing'
import { nextReservation } from '../../domain/occupancy'
import { periodBounds } from '../../domain/period'
import { plateColumn } from '../../domain/plate'
import type { OrgRepo } from '../../lib/repo/types'
import { formatDate, formatRupiah, todayISO } from '../../lib/format'
import type { IdType, Invoice, Lease, Payment, PaymentMethod, PeriodType, Room, Tenant } from '../../types/db'
import { PERIOD_UNIT_LABEL } from '../../types/db'
import { ROOM_AVAILABILITY_LABEL, roomAvailability } from '../leases/leaseUtils'
import type { ScanPrefill } from '../scanner/types'
import { EMPTY_TENANT_FORM, applyScanPrefill, formToTenantPayload, validateTenantForm } from '../tenants/tenantUtils'

export interface QuickCheckInInput {
  room: Room
  /** first night */
  startDate: string
  nights: number
  /** what the guest pays for the whole stay */
  total: number
  /** true: paid in full now with `method`; false: the invoice stays open */
  paid: boolean
  method: PaymentMethod
  /** an existing tenant; when null a new tenant is created from name + phone */
  tenantId: string | null
  name: string
  /** optional: '' saves the tenant without a phone number ("HP nanti") */
  phone: string
}

export interface QuickCheckInPlan {
  /** last night (stored lease.end_date / period_end, SPEC 7.3) */
  end: string
  /** total / nights, rounded to the rupiah */
  pricePerNight: number
  /** set when pricePerNight x nights does not give the total back: the invoice keeps the agreed total */
  baseAmount: number | undefined
}

export function planQuickCheckIn(startDate: string, nights: number, total: number): QuickCheckInPlan | null {
  const plan = planStayBooking(startDate, 'daily', nights, total)
  return plan && { end: plan.end, pricePerNight: plan.pricePerPeriod, baseAmount: plan.baseAmount }
}

/** Bonus-free plan text helper: the lease/invoice summary line, '13 bulan (12 dibayar + 1 bonus)'. */
export function quantityText(quantity: number, bonusQuantity: number, periodType: PeriodType): string {
  const unit = PERIOD_UNIT_LABEL[periodType]
  return bonusQuantity > 0 ? `${quantity + bonusQuantity} ${unit} (${quantity} dibayar + ${bonusQuantity} bonus)` : `${quantity} ${unit}`
}

export interface StayBookingPlan {
  /** last night (stored lease.end_date / period_end, SPEC 7.3), after the paid and the bonus periods */
  end: string
  /** total / paid quantity, rounded to the rupiah: the lease's price per night / week / month */
  pricePerPeriod: number
  /** paid + bonus periods: what the lease and the invoice cover */
  quantityTotal: number
  /** pricePerPeriod x bonus periods, taken off the invoice (0 without bonus) */
  discountAmount: number
  /** set when pricePerPeriod x quantity does not give the total back: the invoice keeps the agreed total (plus the discount) */
  baseAmount: number | undefined
}

/**
 * Lease end, price per period and invoice amounts for `quantity` paid periods of `periodType` from `startDate` for
 * `total`, plus `bonusQuantity` free periods (SPEC 7.4: "12 bulan dibayar, bonus 1 bulan" covers 13 months, invoice
 * 13 x price with 1 x price discounted, total unchanged).
 */
export function planStayBooking(startDate: string, periodType: PeriodType, quantity: number, total: number, bonusQuantity = 0): StayBookingPlan | null {
  if (!startDate || quantity < 1 || total <= 0 || bonusQuantity < 0) return null
  try {
    const quantityTotal = quantity + bonusQuantity
    const { end } = periodBounds(startDate, periodType, 0, quantityTotal)
    const pricePerPeriod = Math.round(total / quantity)
    const discountAmount = pricePerPeriod * bonusQuantity
    return { end, pricePerPeriod, quantityTotal, discountAmount, baseAmount: pricePerPeriod * quantity === total ? undefined : total + discountAmount }
  } catch {
    return null
  }
}

/** '= Rp 180.000 / malam', or '≈ Rp 116.667 / malam (total tetap Rp 350.000)' when the total does not split evenly. */
export function perNightText(plan: QuickCheckInPlan, total: number): string {
  return perPeriodText({ pricePerPeriod: plan.pricePerNight, baseAmount: plan.baseAmount }, total, 'daily')
}

/** '= Rp 600.000 / minggu', or '≈ … / minggu (total tetap Rp X)' when the total does not split evenly. */
export function perPeriodText(plan: Pick<StayBookingPlan, 'pricePerPeriod' | 'baseAmount'>, total: number, periodType: PeriodType): string {
  const unit = PERIOD_UNIT_LABEL[periodType]
  return plan.baseAmount === undefined
    ? `= ${formatRupiah(plan.pricePerPeriod)} / ${unit}`
    : `≈ ${formatRupiah(plan.pricePerPeriod)} / ${unit} (total tetap ${formatRupiah(total)})`
}

export type QuickCheckInErrors = Partial<Record<'name' | 'phone' | 'startDate' | 'nights' | 'total' | 'room', string>>

export function validateQuickCheckIn(input: QuickCheckInInput, leases: Lease[], today: string = todayISO()): QuickCheckInErrors {
  const { quantity, ...rest } = validateStayBooking(
    {
      room: input.room,
      periodType: 'daily',
      startDate: input.startDate,
      quantity: input.nights,
      total: input.total,
      paidAmount: input.paid ? input.total : 0,
      method: input.method,
      tenantId: input.tenantId,
      name: input.name,
      phone: input.phone,
      notes: null,
    },
    leases,
    today,
  )
  return quantity ? { ...rest, nights: quantity } : rest
}

export type StayBookingErrors = Partial<Record<'name' | 'phone' | 'startDate' | 'quantity' | 'bonus' | 'total' | 'paid' | 'deposit' | 'room', string>>

/** The Check-in cepat form's errors (any period type): who, when, how long, the money, and whether the room is free. */
export function validateStayBooking(input: StayBookingInput, leases: Lease[], today: string = todayISO()): StayBookingErrors {
  const errors: StayBookingErrors = {}
  const unit = PERIOD_UNIT_LABEL[input.periodType]
  if (!input.tenantId) {
    const tenantErrors = validateTenantForm({ ...EMPTY_TENANT_FORM, full_name: input.name, phone: input.phone, property_id: input.room.property_id })
    if (tenantErrors.full_name) errors.name = tenantErrors.full_name
    if (tenantErrors.phone) errors.phone = tenantErrors.phone
  }
  if (!input.startDate) errors.startDate = 'Tanggal check-in wajib diisi.'
  if (input.quantity < 1) errors.quantity = `Minimal 1 ${unit}.`
  if ((input.bonusQuantity ?? 0) < 0) errors.bonus = 'Tidak boleh negatif.'
  if (input.total <= 0) errors.total = 'Isi total yang dibayar.'
  if (input.paidAmount < 0) errors.paid = 'Tidak boleh negatif.'
  else if (input.paidAmount > input.total) errors.paid = `Tidak boleh lebih dari total (${formatRupiah(input.total)}).`
  if (input.deposit && input.deposit.amount < 0) errors.deposit = 'Tidak boleh negatif.'
  const plan = planStayBooking(input.startDate, input.periodType, input.quantity, input.total, input.bonusQuantity ?? 0)
  if (plan) {
    // SPEC 7.20: a room booked for later is let until that guest arrives; only a stay that reaches his first night is refused
    const availability = roomAvailability(input.room, leases, input.startDate, plan.end, undefined, today)
    // the night that stops it, when it lies ahead (not a tenant already living there): named with the last check-out day
    const held = availability === 'dipesan' || availability === 'bentrok' ? nextReservation(leases, input.room.id, input.startDate > today ? input.startDate : today) : null
    const booking = held && held.start_date.slice(0, 10) <= plan.end ? held : null
    if (booking) {
      const arrives = formatDate(booking.start_date)
      errors.room = `Kamar ${input.room.name} dipesan mulai ${arrives}: check-out paling lambat ${arrives}. Kurangi lamanya, atau pilih kamar lain.`
    } else if (availability !== 'kosong') {
      errors.room = `Kamar ${input.room.name} ${ROOM_AVAILABILITY_LABEL[availability].toLowerCase()} pada tanggal ini.`
    }
  }
  return errors
}

/** Same-name tenants (spaces and case ignored), so a returning guest is not created twice. */
export function tenantsNamed(tenants: Tenant[], name: string): Tenant[] {
  const key = name.trim().replace(/\s+/g, ' ').toLowerCase()
  if (key.length < 2) return []
  return tenants.filter((t) => t.full_name.trim().replace(/\s+/g, ' ').toLowerCase() === key)
}

/**
 * One document's values from several scans (SPEC 7.19: "Scan ulang" in check-in cepat): what the latest scan applied
 * wins, what it left unticked stays from the earlier one. When the latest scan switched the identity type (KTP ->
 * Paspor or back), the other type's number goes, so a dropped NIK never comes back with a passport.
 */
export function mergeScanPrefill(previous: ScanPrefill | null, next: ScanPrefill): ScanPrefill {
  if (!previous) return next
  const merged: ScanPrefill = { ...previous, ...next }
  if (next.id_type !== previous.id_type) {
    if (next.id_type === 'ktp') {
      if (next.id_number === undefined) delete merged.id_number
      if (next.nationality === undefined) delete merged.nationality
    } else if (next.nik === undefined) {
      delete merged.nik
    }
  }
  return merged
}

/**
 * The identity number check-in cepat saves (SPEC 7.30): the No. KTP (NIK) field, optional, typed by hand or filled by
 * a scan and editable after it. The document type is the scan's (a passport scan makes it the passport number), else
 * KTP.
 */
export interface StayIdentity {
  idType: IdType
  /** the tenant column the number goes in */
  column: 'nik' | 'id_number'
  /** the field's label: 'No. KTP (NIK)', 'Nomor paspor' or 'Nomor identitas' */
  label: string
  /**
   * what the stay carries for the tenant: the scan's values with the number in the field instead of the scanned one
   * (only a valid number; none when the field is empty, so clearing it drops the scanned number), or just the typed
   * number when there was no scan; null when there is neither
   */
  prefill: ScanPrefill | null
  /** why the typed number cannot be saved (the tenant form's own wording), else null */
  error: string | null
}

const IDENTITY_FIELD_LABEL: Record<IdType, string> = { ktp: 'No. KTP (NIK)', passport: 'Nomor paspor', other: 'Nomor identitas' }

/**
 * A number as typed, without what people put between the groups: spaces for any document; for a NIK also dots and
 * dashes ("3273-0125-0590-0002"). A passport number keeps its dashes (they can be part of it) and is upper-cased.
 */
export function compactIdNumber(idType: IdType, typed: string): string {
  return idType === 'ktp' ? typed.replace(/[\s.-]+/g, '') : typed.replace(/\s+/g, '').toUpperCase()
}

export function stayIdentity(scanned: ScanPrefill | null, typed: string): StayIdentity {
  const idType: IdType = scanned?.id_type ?? 'ktp'
  const column = idType === 'ktp' ? 'nik' : 'id_number'
  const compact = compactIdNumber(idType, typed)
  const errors = compact ? validateTenantForm({ ...EMPTY_TENANT_FORM, full_name: 'xx', id_type: idType, [column]: compact }) : {}
  const error = (idType === 'ktp' ? errors.nik : errors.id_number) ?? null
  const value = !compact || error ? null : compact
  let prefill: ScanPrefill | null = null
  if (scanned) {
    prefill = { ...scanned }
    delete prefill.nik
    delete prefill.id_number
  }
  if (value) prefill = { ...(prefill ?? { id_type: idType }), [column]: value }
  return { idType, column, label: IDENTITY_FIELD_LABEL[idType], prefill, error }
}

/** The number a scan read for its own document type ('' when it read none, or the review left it unticked). */
export function scannedNumber(prefill: ScanPrefill | null): string {
  if (!prefill) return ''
  return (prefill.id_type === 'ktp' ? prefill.nik : prefill.id_number) ?? ''
}

/** tenant columns a scan may fill on an existing tenant, besides the identity ones */
const SCAN_FILL_COLUMNS = ['gender', 'birth_place', 'birth_date', 'address', 'religion', 'marital_status', 'occupation'] as const
export type ScanFillColumn = (typeof SCAN_FILL_COLUMNS)[number] | 'id_type' | 'nik' | 'id_number' | 'nationality'

/**
 * What a scan adds to an existing tenant the stay is booked for (SPEC 7.19): only the columns that are still empty on
 * his record; nothing he has is changed (the name never). The identity (type, NIK or passport number) is set only when
 * he has no NIK and no document number yet; a passport keeps the nationality on file when the scan read none, a KTP has
 * no nationality (as the tenant form stores it). Values are normalised as the tenant form saves them.
 */
export function scanFillsTenant(tenant: Tenant, prefill: ScanPrefill): Partial<Pick<Tenant, ScanFillColumn>> {
  const scanned = formToTenantPayload(applyScanPrefill(EMPTY_TENANT_FORM, prefill))
  const patch: Partial<Pick<Tenant, ScanFillColumn>> = {}
  for (const column of SCAN_FILL_COLUMNS) {
    const value = scanned[column]
    if ((tenant[column] === null || tenant[column] === '') && value !== null && value !== undefined) Object.assign(patch, { [column]: value })
  }
  if (!tenant.nik && !tenant.id_number && (scanned.nik || scanned.id_number)) {
    patch.id_type = scanned.id_type
    patch.nik = scanned.nik ?? null
    patch.id_number = scanned.id_number ?? null
    patch.nationality = scanned.id_type === 'passport' ? (scanned.nationality ?? tenant.nationality) : null
  }
  return patch
}

const normalNumber = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, '').toUpperCase()

/**
 * The document number a scan carries, as the tenant row stores it: the NIK of a KTP, or the passport (other document)
 * number upper-cased without spaces; null when the scan has none (unreadable, or unticked in the review).
 */
export function scannedDocument(prefill: ScanPrefill | null): { column: 'nik' | 'id_number'; value: string } | null {
  if (!prefill) return null
  const column = prefill.id_type === 'ktp' ? 'nik' : 'id_number'
  const value = normalNumber(prefill[column])
  return value ? { column, value } : null
}

/** The tenant who already carries the scanned document's number (SPEC 7.19: NIK or passport number), or null. */
export function tenantByDocument(tenants: Tenant[], prefill: ScanPrefill | null): Tenant | null {
  const doc = scannedDocument(prefill)
  return doc ? tenants.find((t) => normalNumber(t[doc.column]) === doc.value) ?? null : null
}

/**
 * The same-name tenants a scanned card can still be (SPEC 7.19): one whose number of the same kind (NIK, or passport
 * number) is known and differs from the scanned one is another person and is not offered; one without it, or with the
 * same, is. Without a scanned number: everyone with that name.
 */
export function sameNameCandidates(tenants: Tenant[], name: string, prefill: ScanPrefill | null): Tenant[] {
  const named = tenantsNamed(tenants, name)
  const doc = scannedDocument(prefill)
  return doc ? named.filter((t) => !normalNumber(t[doc.column]) || normalNumber(t[doc.column]) === doc.value) : named
}

/**
 * Who the stay in check-in cepat goes to (SPEC 7.4, 7.19, 7.30). `newChoice` (the "Orang lain" / "Bukan dia?" choice)
 * always means a new tenant; otherwise the tenant who carries the document number (scanned or typed, `byDocument`).
 * With a scan, nobody is picked by name alone, so the card's data never lands on the wrong record: a same-name tenant
 * picked by hand, else a new tenant. Without a scan and without a number: the tenant picked among the same-name ones,
 * or the only one (resolveTenantChoice). Without a scan but with a typed number (`typedIdType`, its document type):
 * a same-name tenant picked by hand while he still fits it, and no other in his place (`named`: every tenant with the
 * name as typed, to tell a pick the number ruled out from one made for an earlier spelling of the name); nothing
 * picked, the only same-name tenant only when he has no identity number on file at all and is recorded with that
 * document type (one with another number, of either kind, is another person; a passport holder is not given a NIK by
 * name alone).
 */
export function resolveScanTenant(input: {
  sameName: Tenant[]
  byDocument: Tenant | null
  choice: string
  newChoice: string
  scanned: ScanPrefill | null
  typedIdType?: IdType | null
  named?: Tenant[]
}): string | null {
  const { sameName, byDocument, choice, newChoice, scanned, typedIdType, named } = input
  if (choice === newChoice) return null
  if (byDocument) return byDocument.id
  if (scanned) return sameName.find((t) => t.id === choice)?.id ?? null
  if (!typedIdType) return resolveTenantChoice(sameName, choice, newChoice)
  const picked = sameName.find((t) => t.id === choice)
  if (picked) return picked.id
  // a tenant picked by hand under this name who no longer fits the number: not silently replaced by another
  if (choice !== '' && (named ?? sameName).some((t) => t.id === choice)) return null
  const only = sameName.length === 1 ? sameName[0] : null
  return only && !only.nik && !only.id_number && only.id_type === typedIdType ? only.id : null
}

/** Two document numbers (scannedDocument) are the same one, or both absent. */
export function sameDocument(a: { column: string; value: string } | null, b: { column: string; value: string } | null): boolean {
  return (a?.column ?? null) === (b?.column ?? null) && (a?.value ?? null) === (b?.value ?? null)
}

/**
 * Which existing tenant the stay goes to: the one picked among the same-name tenants, or the only one when nothing was
 * picked; null for a new tenant. A pick made for an earlier spelling of the name no longer counts once the name changed.
 */
export function resolveTenantChoice(sameName: Tenant[], choice: string, newChoice: string): string | null {
  if (choice === newChoice) return null
  const picked = sameName.find((t) => t.id === choice)
  if (picked) return picked.id
  return sameName.length === 1 ? sameName[0].id : null
}

export interface QuickCheckInDeps {
  repo: OrgRepo
  insertFromDraft: (input: InvoiceDraftInput, notes: string | null) => Promise<{ invoice: Invoice; draft: InvoiceDraft }>
  canWriteInvoiceStatus: boolean
  /** every invoice of the org (numbering) */
  orgInvoices: Invoice[]
  /** payment date: today */
  todayISO: string
}

/** Thrown when some rows were already written, so the caller can avoid a duplicate on retry or show the lease. */
export class QuickCheckInError extends Error {
  readonly createdTenant: Tenant | null
  readonly lease: Lease | null
  constructor(message: string, createdTenant: Tenant | null, lease: Lease | null) {
    super(message)
    this.name = 'QuickCheckInError'
    this.createdTenant = createdTenant
    this.lease = lease
  }
}

export interface StayBookingInput {
  room: Room
  periodType: PeriodType
  /** first night; a future day books the room ("Dipesan") */
  startDate: string
  /** nights / weeks / months */
  quantity: number
  /** agreed total for the whole stay */
  total: number
  /** paid now: the whole total, a DP, or 0 */
  paidAmount: number
  method: PaymentMethod
  /** an existing tenant; when null a new tenant is created from name + phone */
  tenantId: string | null
  name: string
  /** optional: '' saves the tenant without a phone number ("HP nanti") */
  phone: string
  /** lease notes */
  notes: string | null
  /** optional: the tenant's vehicle plate(s) as typed; saved as normalizePlate writes them (SPEC 7.11) */
  vehiclePlate?: string | null
  /** free periods on top of the paid `quantity` ("bonus 1 bulan"); the invoice discounts them */
  bonusQuantity?: number
  /** uang jaminan agreed for the lease; paidNow records it as received today with `method` */
  deposit?: { amount: number; paidNow: boolean } | null
  /** SPEC 7.36: the proof photo of what is paid now, written on the rent and on the deposit payment row */
  proofPath?: string | null
  /**
   * the values read from the tenant's KTP / passport (SPEC 7.19), saved on the tenant that is created (identity type
   * and number, gender, birth place and date, address, ...); `name` still decides the name. Ignored for an existing tenant.
   */
  tenantPrefill?: ScanPrefill | null
}

export interface StayBookingResult {
  lease: Lease
  invoice: Invoice
  tenantId: string
  /** the tenant this booking created, or null when an existing one was used */
  createdTenant: Tenant | null
  payment: Payment | null
  depositPayment: Payment | null
}

/**
 * Tenant (if new) -> lease (active, start = the check-in day) -> first invoice (insertFromDraft; bonus periods as a
 * discount, noted 'bonus N bulan') -> rent payment for `paidAmount` (marked 'DP' when below the total, as in the
 * wizard) -> invoice status -> deposit payment ('Uang jaminan'). Throws QuickCheckInError naming what was already
 * written.
 */
export async function saveStayBooking(input: StayBookingInput, deps: QuickCheckInDeps): Promise<StayBookingResult> {
  const bonus = input.bonusQuantity ?? 0
  const plan = planStayBooking(input.startDate, input.periodType, input.quantity, input.total, bonus)
  if (!plan) throw new Error(`Isi tanggal, jumlah ${PERIOD_UNIT_LABEL[input.periodType]}, dan total.`)
  const depositAmount = input.deposit && input.deposit.amount > 0 ? input.deposit.amount : 0
  const { repo } = deps
  let createdTenant: Tenant | null = null
  let lease: Lease | null = null
  try {
    let tenantId = input.tenantId
    if (!tenantId) {
      const scanned = input.tenantPrefill ? applyScanPrefill(EMPTY_TENANT_FORM, input.tenantPrefill) : EMPTY_TENANT_FORM
      createdTenant = await repo.insert('tenants', formToTenantPayload({ ...scanned, full_name: input.name, phone: input.phone, property_id: input.room.property_id }))
      tenantId = createdTenant.id
    }
    lease = await repo.insert('leases', {
      property_id: input.room.property_id,
      room_id: input.room.id,
      tenant_id: tenantId,
      period_type: input.periodType,
      price_per_period: plan.pricePerPeriod,
      deposit_amount: depositAmount,
      start_date: input.startDate,
      end_date: plan.end,
      status: 'active',
      checkout_date: null,
      ...plateColumn(input.vehiclePlate),
      notes: input.notes?.trim() || null,
    })
    const { invoice } = await deps.insertFromDraft(
      {
        lease,
        addons: [],
        quantity: plan.quantityTotal,
        baseAmount: plan.baseAmount,
        discountAmount: plan.discountAmount > 0 ? plan.discountAmount : undefined,
        existingInvoices: [],
        orgInvoices: deps.orgInvoices,
      },
      bonus > 0 ? `bonus ${bonus} ${PERIOD_UNIT_LABEL[input.periodType]}` : null,
    )
    let payment: Payment | null = null
    if (input.paidAmount > 0) {
      const amount = Math.min(input.paidAmount, invoice.total_amount)
      payment = await repo.insert('payments', {
        property_id: input.room.property_id,
        invoice_id: invoice.id,
        lease_id: lease.id,
        amount,
        paid_at: deps.todayISO,
        method: input.method,
        kind: 'rent',
        notes: amount < invoice.total_amount ? 'DP' : null,
        ...proofColumn(input.proofPath),
      })
      const status = deriveInvoiceStatus(invoice.total_amount, amount, invoice.status)
      if (status !== invoice.status && deps.canWriteInvoiceStatus) await repo.update('invoices', invoice.id, { status })
    }
    let depositPayment: Payment | null = null
    if (depositAmount > 0 && input.deposit?.paidNow) {
      depositPayment = await repo.insert('payments', {
        property_id: input.room.property_id,
        invoice_id: null,
        lease_id: lease.id,
        amount: depositAmount,
        paid_at: deps.todayISO,
        method: input.method,
        kind: 'deposit',
        notes: 'Uang jaminan',
        ...proofColumn(input.proofPath),
      })
    }
    return { lease, invoice, tenantId, createdTenant, payment, depositPayment }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal menyimpan check-in.'
    throw new QuickCheckInError(msg, createdTenant, lease)
  }
}

export async function saveQuickCheckIn(input: QuickCheckInInput, deps: QuickCheckInDeps): Promise<{ lease: Lease; invoice: Invoice; tenantId: string }> {
  if (!planQuickCheckIn(input.startDate, input.nights, input.total)) throw new Error('Isi tanggal, jumlah malam, dan total.')
  const { lease, invoice, tenantId } = await saveStayBooking(
    {
      room: input.room,
      periodType: 'daily',
      startDate: input.startDate,
      quantity: input.nights,
      total: input.total,
      paidAmount: input.paid ? input.total : 0,
      method: input.method,
      tenantId: input.tenantId,
      name: input.name,
      phone: input.phone,
      notes: null,
    },
    deps,
  )
  return { lease, invoice, tenantId }
}

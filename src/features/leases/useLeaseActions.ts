/**
 * Multi-step writes of the leases module. Every function performs its repo calls sequentially, keeps the
 * derived data consistent (SPEC 2b: invoices.status via deriveInvoiceStatus, leases.end_date on issue/void)
 * and invalidates the affected tables at the end. Money/date rules are delegated to src/domain.
 */
import { useMemo } from 'react'
import { useOrg } from '../../hooks/useOrg'
import { useInvalidate } from '../../hooks/useTable'
import type { AddonBilling, Invoice, Lease, LeaseAddon, OrgTableName, Payment, PaymentMethod, PeriodType, Room, Tenant } from '../../types/db'
import {
  buildInvoiceDraft,
  depositBalance,
  deriveInvoiceStatus,
  isChargeInvoice,
  latestCoveredThrough,
  paidAmountFor,
  type InvoiceDraft,
  type InvoiceDraftInput,
} from '../../domain/billing'
import { checkinTooOldToCancel, correctionDataChanged, correctionNoteLine, editableDeposit, editablePayment, planCorrection, type CorrectionBase, type CorrectionForm, type CorrectionPlan } from './correctionModel'
import { CHARGE_PAYMENT_NOTE, chargeInvoiceRow, hasChargeErrors, validateCharge, type ChargeInput, type ChargePayWith } from './charges'
import { formatCheckout, formatDate, formatRupiah, todayISO } from '../../lib/format'
import { checkoutAddedNights, guardedNights, overlappingLease } from '../../domain/occupancy'
import { normalizePlate } from '../../domain/plate'
import {
  LEASE_DATA_CHANGED_MESSAGE,
  PLANNED_CHECKOUT_INACTIVE_MESSAGE,
  ROOM_AVAILABILITY_LABEL,
  VEHICLE_PLATE_INACTIVE_MESSAGE,
  addonAmountUpdates,
  allocateAcrossInvoices,
  appendLeaseNote,
  appendMoveNote,
  cancelledLeaseEndDate,
  closingInvoiceWrites,
  extensionLeasePatch,
  futureInvoicesAtCheckout,
  invoiceInsertFromDraft,
  invoicesToPinType,
  leaseDataChanged,
  openInvoicesSorted,
  plannedCheckoutBookedMessage,
  plannedCheckoutError,
  plannedCheckoutHeldNights,
  rentRefundExpense,
  rentRefundsToRecord,
  moveRoomAvailability,
  MOVE_LEASE_CHANGED_MESSAGE,
  unrecordedRentRefunds,
  type Allocation,
  type DepositSettlement,
  type InvoiceWrite,
  type PartialDecision,
} from './leaseUtils'
import { isSamePayment, validatePaymentEdit, type PaymentEditContext, type PaymentEditPatch } from './paymentEdit'
import { REDATE_INACTIVE_MESSAGE, REDATE_STAFF_MESSAGE, planLeaseRedate, redateDataChanged, redateNoteLine, type LeaseRedatePlan } from './redate'
import { CANCEL_CHECKIN_NOTE, CANCEL_CHECKIN_STAFF_MESSAGE, CANCEL_CHECKIN_TOO_OLD_MESSAGE, CHARGE_SHAPE_MESSAGE, CHECKOUT_TOO_FAR_MESSAGE, INVOICE_ZERO_MESSAGE, PAYMENT_STAY_OVER_MESSAGE, StaleWriteError, checkoutTooFar, type CancelCheckinResult } from '../../lib/repo/types'
import { runAsOfflineAction, runOnlineOnly } from '../../lib/offline/actionGroup'
import { proofColumn, withProof, type Proof } from '../proof/proofUpload'
import { onlineOnly, requireOnline } from '../../lib/offline/requireOnline'
import { isFetchFailure, markMaybeSaved } from '../../lib/networkError'

export type { PartialDecision } from './leaseUtils'

/** issueInvoice wrote the invoice but not the lease update after it: the invoice exists (SPEC 7.13 names what is left). */
export class InvoiceIssuedError extends Error {
  readonly invoice: Invoice
  constructor(message: string, invoice: Invoice) {
    super(message)
    this.name = 'InvoiceIssuedError'
    this.invoice = invoice
  }
}

/**
 * addCharge saved the charge but a step after it failed (SPEC 7.31): the charge exists, so the dialog must not offer to
 * save it again; what is left is paid from the invoice list.
 */
export class ChargeSavedError extends Error {
  readonly invoice: Invoice
  constructor(message: string, invoice: Invoice) {
    super(message)
    this.name = 'ChargeSavedError'
    this.invoice = invoice
  }
}

export const CHARGE_CANCELLED_MESSAGE = 'Sewa yang dibatalkan tidak bisa diberi biaya tambahan.'
export const LEASE_NOT_ACTIVE_MESSAGE = 'Sewa ini sudah selesai atau dibatalkan di perangkat lain, jadi tidak bisa diperpanjang. Tidak ada yang disimpan.'
export const PAYMENT_CANCELLED_MESSAGE = 'Sewa ini sudah dibatalkan, jadi tidak ada lagi yang harus dibayar. Tidak ada yang disimpan.'
export const CHECKOUT_CANCELLED_MESSAGE = 'Sewa ini sudah dibatalkan, jadi tidak perlu check-out. Tidak ada yang disimpan. Tutup layar ini.'
export const CHECKOUT_ENDED_MESSAGE = 'Sewa ini sudah tercatat check-out, jadi tidak perlu diulang. Tutup layar ini.'
export { INVOICE_ZERO_MESSAGE }
export const SETTLE_DISCOUNT_MESSAGE = 'Anggap lunas mengurangi tagihan. Minta pemilik/admin yang melakukannya.'
export const DISCOUNT_STAFF_MESSAGE = 'Diskon diberikan oleh pemilik/admin. Beri tahu pemilik.'
export const EXCESS_STAFF_MESSAGE = 'Uang yang diterima lebih besar dari sisa tagihan. Periksa angka nolnya. Kalau uangnya memang lebih, beri tahu pemilik.'
export const CORRECTION_STAFF_MESSAGE = 'Hanya pemilik/admin atau staf yang diberi izin koreksi yang dapat mengubah data ini.'
export const CORRECTION_CANCELLED_MESSAGE = 'Sewa yang dibatalkan tidak bisa dikoreksi.'
export const CORRECTION_NOTHING_MESSAGE = 'Belum ada yang diubah.'

/**
 * correctLease saved some steps and then failed (SPEC 7.37): the dialog says which and does not save again.
 * `lost`: the failed step got no answer (no signal), so the server may have stored it all the same; that step is then
 * never called "belum", also when it was the first one.
 */
export class CorrectionPartialError extends Error {
  readonly saved: string[]
  readonly unsaved: string[]
  constructor(saved: string[], unsaved: string[], detail: string, lost = false) {
    const maybe = lost ? unsaved[0] : undefined
    const rest = lost ? unsaved.slice(1) : unsaved
    const parts =
      saved.length === 0
        ? [`Mungkin sudah tersimpan: ${maybe}.`]
        : [`Hanya sebagian tersimpan. Sudah tersimpan: ${saved.join(', ')}.`, maybe ? `Mungkin sudah tersimpan juga: ${maybe}.` : null, rest.length > 0 ? `BELUM tersimpan: ${rest.join(', ')}.` : null]
    super([...parts.filter(Boolean), `Sebab: ${detail}.`, 'Tutup, periksa angka di halaman sewa, lalu koreksi lagi yang belum.'].join(' '))
    this.name = 'CorrectionPartialError'
    this.saved = saved
    this.unsaved = unsaved
  }
}

/** "Batalkan check-in" got no answer and the stay does not show it: it may still be cancelled, so never "belum". */
export class CancelUnsureError extends Error {
  constructor() {
    // the stay may be cancelled already, and then the sheet and this button are gone: never send them looking for it
    super('Mungkin sudah dibatalkan: sinyal putus. Tunggu sinyal, lalu periksa. Kalau tombol "Batalkan check-in ini" masih ada, tekan sekali lagi. Kalau tamunya dari daftar tunggu, periksa juga Daftar tunggu.')
    this.name = 'CancelUnsureError'
  }
}

/**
 * checkout saved some steps and then failed (SPEC 7.38): the dialog says which, and a second tap records only `rest` of
 * the deposit. Without it "Belum tersimpan" would send her to give the deposit back, or record it, a second time.
 */
export class CheckoutPartialError extends Error {
  readonly saved: string[]
  readonly rest: DepositSettlement
  readonly detail: string
  constructor(saved: string[], rest: DepositSettlement, detail: string) {
    super(checkoutPartialText(saved, detail))
    this.name = 'CheckoutPartialError'
    this.saved = saved
    this.rest = rest
    this.detail = detail
  }
}

export function checkoutPartialText(saved: string[], detail: string, maybeEnded = false): string {
  if (maybeEnded)
    return `Check-out mungkin sudah tersimpan: sinyal putus. Sudah tersimpan: ${saved.join(', ')}. Tunggu sinyal, lalu periksa dulu. Kalau kamarnya masih terisi, tekan "Selesaikan checkout" sekali lagi; yang sudah tersimpan tidak dicatat dua kali.`
  return `Check-out belum selesai. Sudah tersimpan: ${saved.join(', ')}. BELUM tersimpan: check-out. Sebab: ${detail}. Tekan "Selesaikan checkout" sekali lagi; yang sudah tersimpan tidak dicatat dua kali.`
}

export interface CorrectLeaseInput {
  /** what the dialog was opened on (correctionBase) */
  base: CorrectionBase
  form: CorrectionForm
  /** the room's rate for the lease's period type, null when unset */
  standardRate: number | null
  /** the warnings the person ticked away, in plain words (skippedWarnings) */
  skipped: string[]
  tenants?: Pick<Tenant, 'id' | 'full_name'>[]
  /** the day written in the note; default today */
  today?: string
}

export interface CorrectLeaseResult {
  plan: CorrectionPlan
  /** everything is saved except the note line */
  noteWarning?: string
}

/** The error's own words without its closing full stop: it is quoted mid-sentence ('…: <detail>. Bayar …'). */
export function errorDetail(err: unknown): string {
  return (err instanceof Error ? err.message : 'kesalahan tak dikenal').replace(/[.\s]+$/, '')
}

export interface ChargeResult {
  invoice: Invoice
  /** the payment made with it; null for 'Bayar nanti' */
  payment: Payment | null
}

/** SPEC 7.6 Ubah tanggal mulai sewa */
export interface RedateLeaseActionInput {
  lease: Lease
  /** the lease's invoices this screen planned (and previewed) from */
  invoices: Invoice[]
  newStart: string
  /** 'Alasan' (optional), appended to the note line */
  reason?: string | null
  /** to name the tenant of a colliding lease */
  tenants?: Pick<Tenant, 'id' | 'full_name'>[]
  /** a correction that also shortens the stay: its new last night (PlanLeaseRedateOptions.endAt) */
  endAt?: string
  /** the day written in the note; default today */
  today?: string
}

export interface IssueInvoiceInput {
  lease: Lease
  addons: LeaseAddon[]
  quantity: number
  periodEnd?: string
  baseAmount?: number
  /** period type for this invoice (SPEC 5.2); default the lease's */
  periodType?: PeriodType
  /** agreed price per period for this invoice (SPEC 5.4); always pass it when periodType differs */
  pricePerPeriod?: number
  /** 'Jadikan jenis/harga tetap sewa ini': copy type/price to the lease and append a note */
  makePermanent?: boolean
  /** add-ons amount override for this invoice (permanentSwitchAddonsAmount when the new type is made permanent) */
  addonsAmount?: number
  /**
   * new per_period add-on amounts by id, expressed per NEW unit; written to lease_addons only when the type
   * switch is made permanent (see rescaledAddonDefaults)
   */
  addonAmounts?: Record<string, number>
  extraAmount?: number
  discountAmount?: number
  notes: string | null
  /**
   * SPEC 7.12: the agreed deposit (uang jaminan) after this extension, when it switches a daily stay to weekly or
   * monthly; written to the lease with the extension's other changes (owner/admin only, a lease term)
   */
  depositAmount?: number
  /** invoices of this lease */
  existingInvoices: Invoice[]
  /** every invoice of the org (numbering) */
  orgInvoices: Invoice[]
  /**
   * one id per opened sheet: a switch made permanent runs without the outbox, so the answer to its bill can get lost
   * after the server stored it. Saving again from the same sheet then finds that bill instead of making a second one.
   */
  invoiceId?: string
}

export interface RentPaymentInput {
  invoice: Invoice
  lease: Lease
  payments: Payment[]
  amount: number
  method: PaymentMethod
  paidAt: string
  notes: string | null
  /** amount < outstanding: add the difference as discount so the invoice becomes paid (SPEC 2b.7) */
  settleWithDiscount?: boolean
  /** amount > outstanding: record the excess as a kind='other' income (SPEC 2b.7) */
  excessAsOther?: boolean
  /** SPEC 7.36: the proof photo of this payment (actions.withProof); its excess row shares it */
  proof?: Proof
}

export interface RentPaymentResult {
  payment: Payment
  /** outstanding after this payment (0 = lunas) */
  remaining: number
  excessRecorded: number
  /**
   * Set when the rent row is saved but the excess ('other' income) insert failed: the action still succeeds (the rent is
   * recorded, a second tap would pay again) and the dialog shows this text. The write may have reached the server
   * without its answer, so the text asks to look in Pemasukan Lain before recording the excess again.
   */
  excessWarning?: string
}

export interface CheckoutInput {
  lease: Lease
  checkoutDate: string
  invoices: Invoice[]
  payments: Payment[]
  settlement: DepositSettlement
  /** decision per partially-paid invoice whose period starts on or after the checkout date (see futureInvoicesAtCheckout) */
  partialDecisions: Record<string, PartialDecision>
  /** SPEC 7.36: the proof photo of the payments taken from the deposit */
  proof?: Proof
}

export interface CancelInput {
  lease: Lease
  invoices: Invoice[]
  payments: Payment[]
  /** decision per partial invoice id */
  partialDecisions: Record<string, PartialDecision>
  settlement: DepositSettlement
  dateISO: string
  proof?: Proof
}

export function useLeaseActions() {
  const { repo, role, inputOnly, canCorrect } = useOrg()
  const invalidate = useInvalidate()

  return useMemo(() => {
    const isAdmin = role === 'owner' || role === 'admin'
    // In Supabase mode a trigger maintains invoices.status and staff cannot update invoices (RLS);
    // in demo mode the UI must persist the derived status itself (SPEC section 3).
    const canWriteInvoiceStatus = repo.mode === 'local' || isAdmin
    // "Boleh koreksi harga & tanggal": owners/admins, and the staff members they flagged (organization_members.can_correct)
    const corrects = isAdmin || canCorrect === true
    // Staff may never void or delete invoices, delete payments or cancel a lease (SPEC 3, 6.2); the UI hides those actions
    // and the actions refuse them before any write, so a multi-step action never stops half-way. canEditInvoices covers
    // voiding, deleting and closing; correcting saved figures is canUpdateInvoices / canUpdatePayments.
    const canEditInvoices = isAdmin
    const canUpdateInvoices = corrects
    const canUpdatePayments = corrects
    // Staff may extend, check out and move rooms, but change a lease's price, deposit, type or start date only when
    // allowed to correct (SPEC 6.2).
    const canEditLeaseTerms = corrects
    const STAFF_INVOICE_ERROR = 'Hanya pemilik/admin yang dapat mengubah tagihan.'
    const STAFF_TERMS_ERROR = 'Hanya pemilik/admin yang dapat mengubah harga atau jenis sewa.'
    const STAFF_DEPOSIT_ERROR = 'Hanya pemilik/admin yang dapat mengubah deposit yang disepakati.'

    /**
     * An action that needs the server (SPEC 7.35.4): refused at once, before any read or write, when there is no
     * connection or records wait (requireOnline), and run with queueing switched off. When the connection drops after
     * its first write, the next write throws the network error instead of joining the outbox, so it is never half-queued.
     */
    const gated =
      <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> =>
        onlineOnly(repo, () => fn(...args))

    async function syncInvoiceStatus(invoiceId: string): Promise<void> {
      const inv = await repo.get('invoices', invoiceId)
      if (!inv) return
      const pays = await repo.list('payments', { where: { invoice_id: invoiceId } })
      const status = deriveInvoiceStatus(inv.total_amount, paidAmountFor(invoiceId, pays), inv.status)
      if (status !== inv.status && canWriteInvoiceStatus) await repo.update('invoices', invoiceId, { status })
    }

    /**
     * The amounts of an invoice this screen computed from must still be the stored ones: the database requires
     * total = base + add-on + extra − discount, and since the rent of an invoice can be corrected (SPEC 7.5) another
     * device may have changed it after this screen loaded. Refuse with the usual message instead of a raw DB error.
     *
     * With `screenPayments` (SPEC 7.33.2, a rent payment) the invoice must also still be open and its rent payments must
     * add up to what the screen shows: a payment recorded meanwhile (second phone, a tap whose answer got lost) makes the
     * screen's outstanding amount wrong. `strict: false` then compares only the total, the amount a payment is checked
     * against; the default also compares every part (needed when the write changes the discount).
     */
    async function assertInvoiceUnchanged(invoice: Invoice, screenPayments?: Payment[], strict = true): Promise<void> {
      const fresh = await repo.get('invoices', invoice.id)
      let same = !!fresh && fresh.total_amount === invoice.total_amount
      if (same && strict) {
        same =
          fresh!.base_amount === invoice.base_amount &&
          fresh!.addons_amount === invoice.addons_amount &&
          fresh!.extra_amount === invoice.extra_amount &&
          fresh!.discount_amount === invoice.discount_amount
      }
      if (same && screenPayments) {
        same = fresh!.status !== 'void'
        if (same) {
          const freshPayments = await repo.list('payments', { where: { invoice_id: invoice.id } })
          same = paidAmountFor(invoice.id, freshPayments) === paidAmountFor(invoice.id, screenPayments)
        }
      }
      if (!same) {
        await invalidate('invoices', 'payments')
        throw new Error(LEASE_DATA_CHANGED_MESSAGE)
      }
    }

    /**
     * SPEC 7.6: a start-date correction (redateLease) on another device moves every period of the lease. A bill, check-out
     * or cancel computed from the old schedule would leave nights unbilled or void the wrong invoice, so the stored start
     * must still be the one this screen planned from. Only that correction (or an admin editing start_date directly)
     * moves it, so every other flow behaves as before.
     */
    async function leaseStartMoved(lease: Lease): Promise<boolean> {
      const fresh = await repo.get('leases', lease.id)
      return !!fresh && fresh.start_date !== lease.start_date
    }

    /**
     * A stay that was checked out or cancelled on another phone is not extended from a screen that still shows it
     * running: the bill would be owed by nobody, and money could be taken for a room that is free.
     */
    async function assertStillActive(lease: Lease): Promise<void> {
      const fresh = await repo.get('leases', lease.id)
      if (!fresh || fresh.status === 'active') return
      await invalidate('invoices', 'leases')
      throw new Error(LEASE_NOT_ACTIVE_MESSAGE)
    }

    /**
     * SPEC 7.7: the database refuses an extension that runs into another booking of the room (leases_overlap_guard). Check
     * the same rule on fresh rows BEFORE the invoice is written, so a refused extension leaves no invoice behind, and name
     * the booking in the way. Only an extension the guard would refuse is stopped here.
     */
    async function assertExtensionFree(input: IssueInvoiceInput): Promise<void> {
      let draft: InvoiceDraft
      try {
        draft = buildInvoiceDraft({
          lease: input.lease,
          addons: input.addons,
          quantity: input.quantity,
          periodEnd: input.periodEnd,
          baseAmount: input.baseAmount,
          periodType: input.periodType,
          pricePerPeriod: input.pricePerPeriod,
          addonsAmount: input.addonsAmount,
          extraAmount: input.extraAmount,
          discountAmount: input.discountAmount,
          existingInvoices: input.existingInvoices,
          orgInvoices: input.orgInvoices,
        })
      } catch {
        return // the write itself reports the problem
      }
      const nights = guardedNights(input.lease, { ...input.lease, end_date: draft.new_lease_end_date }, todayISO())
      if (!nights) return
      const roomLeases = await repo.list('leases', { where: { room_id: input.lease.room_id } })
      const other = overlappingLease(roomLeases, input.lease.room_id, nights.from, nights.to, input.lease.id)
      if (!other) return
      const tenant = await repo.get('tenants', other.tenant_id).catch(() => null)
      await invalidate('leases')
      throw new Error(
        `Kamar ini sudah ${other.start_date > todayISO() ? 'dipesan' : 'ditempati'} ${tenant?.full_name ?? 'penyewa lain'} mulai ${formatDate(other.start_date)}, ` +
          `jadi sewa ini tidak bisa diperpanjang sampai ${formatCheckout(draft.new_lease_end_date)}. Perpendek perpanjangan atau pindahkan salah satu ke kamar lain.`,
      )
    }

    /**
     * The database refuses staff a check-out day that runs over another booking of the room (leases_overlap_guard): the
     * ended stay would hold those nights. Checked before the deposit is given back, naming the booking in the way.
     */
    async function assertCheckoutDayFree(lease: Lease, checkoutDate: string): Promise<void> {
      const today = todayISO()
      const nights = isAdmin ? null : checkoutAddedNights(lease, checkoutDate, today)
      if (!nights) return
      // earliest first: the day named below is then the latest that works
      const roomLeases = (await repo.list('leases', { where: { room_id: lease.room_id } })).sort((a, b) => a.start_date.localeCompare(b.start_date))
      const other = overlappingLease(roomLeases, lease.room_id, nights.from, nights.to, lease.id)
      if (!other) return
      const tenant = await repo.get('tenants', other.tenant_id).catch(() => null)
      throw new Error(
        `Kamar ini sudah ${other.start_date > today ? 'dipesan' : 'ditempati'} ${tenant?.full_name ?? 'penyewa lain'} mulai ${formatDate(other.start_date)}. ` +
          `Pilih tanggal check-out paling lambat ${formatDate(other.start_date > nights.from ? other.start_date : nights.from)}.`,
      )
    }

    /** Insert an invoice from a draft; on a duplicate number (two devices) rebuild with fresh numbering (SPEC 2b.11). */
    async function insertFromDraft(input: InvoiceDraftInput, notes: string | null, id?: string): Promise<{ invoice: Invoice; draft: InvoiceDraft }> {
      let orgInvoices = input.orgInvoices ?? input.existingInvoices
      for (let attempt = 0; ; attempt++) {
        const draft = buildInvoiceDraft({ ...input, orgInvoices })
        try {
          // period_type = the draft's effective type (SPEC 5.2), not necessarily the lease's.
          const invoice = await repo.insert('invoices', { ...invoiceInsertFromDraft(input.lease, draft, notes), ...(id ? { id } : {}) })
          return { invoice, draft }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (attempt < 2 && /Nomor tagihan sudah dipakai/i.test(msg)) {
            orgInvoices = await repo.list('invoices')
            continue
          }
          throw err
        }
      }
    }

    /**
     * One tap = one offline action: the invoice, the lease end date and the deposit it queues go or stay together
     * (SPEC 7.35.4). A type or price switch made permanent writes lease terms, which stay online-only: that whole action
     * waits for the connection and runs with queueing off, so no invoice is queued without the lease change that goes
     * with it (also not when the connection drops half-way). A plain extension may be queued.
     */
    function issueInvoice(input: IssueInvoiceInput): Promise<Invoice> {
      const switchesTerms = (input.periodType ?? input.lease.period_type) !== input.lease.period_type || (input.pricePerPeriod ?? input.lease.price_per_period) !== input.lease.price_per_period
      if (input.makePermanent && switchesTerms) {
        return onlineOnly(repo, async () => {
          const { known, earlier } = await billOfEarlierTry(input)
          return issueInvoiceSteps(known, earlier)
        })
      }
      return runAsOfflineAction('Tagihan berikutnya', () => issueInvoiceSteps({ ...input, invoiceId: undefined }))
    }

    /**
     * Before a permanent switch is billed (no outbox there): the bill an earlier try of the same sheet stored although
     * its answer got lost, and the input without that bill, so the draft is for the same period again. Any other bill
     * this screen does not show yet (that earlier try, the sheet opened again; another phone) is refused.
     */
    async function billOfEarlierTry(input: IssueInvoiceInput): Promise<{ known: IssueInvoiceInput; earlier: Invoice | null }> {
      const stored = await repo.list('invoices', { where: { lease_id: input.lease.id } })
      const earlier = stored.find((i) => i.id === input.invoiceId) ?? null
      const others = (rows: Invoice[]) => rows.filter((i) => i.id !== input.invoiceId)
      const live = (rows: Invoice[]) =>
        others(rows)
          .filter((i) => i.lease_id === input.lease.id && i.status !== 'void')
          .map((i) => i.id)
          .sort()
          .join()
      if (earlier?.status === 'void' || live(stored) !== live(input.existingInvoices)) {
        await invalidate('invoices', 'leases')
        throw new Error(LEASE_DATA_CHANGED_MESSAGE)
      }
      return { known: { ...input, existingInvoices: others(input.existingInvoices), orgInvoices: others(input.orgInvoices) }, earlier }
    }

    /** The bill stored by the earlier try, when what is typed now still makes the same one. */
    async function continueEarlierBill(earlier: Invoice, input: InvoiceDraftInput): Promise<{ invoice: Invoice; draft: InvoiceDraft }> {
      const draft = buildInvoiceDraft(input)
      const same = (['period_start', 'period_end', 'period_type', 'quantity', 'base_amount', 'total_amount'] as const).every((k) => earlier[k] === draft[k])
      if (same) return { invoice: earlier, draft }
      await invalidate('invoices', 'leases')
      throw new InvoiceIssuedError(
        `Tagihan ${earlier.invoice_number} ${formatRupiah(earlier.total_amount)} sudah tersimpan waktu Simpan pertama, dengan isi yang lama. Harga atau jenis sewa belum diganti.`,
        earlier,
      )
    }

    async function issueInvoiceSteps(input: IssueInvoiceInput, earlier: Invoice | null = null): Promise<Invoice> {
      if (input.makePermanent && !canEditLeaseTerms) {
        const type = input.periodType ?? input.lease.period_type
        const price = input.pricePerPeriod ?? input.lease.price_per_period
        if (type !== input.lease.period_type || price !== input.lease.price_per_period) throw new Error(STAFF_TERMS_ERROR)
      }
      const depositChange = input.depositAmount !== undefined && input.depositAmount !== input.lease.deposit_amount
      if (depositChange && (!Number.isInteger(input.depositAmount) || input.depositAmount! < 0)) throw new Error('Deposit tidak boleh negatif.')
      // the agreed deposit is a lease term like the price: the database refuses it from other staff (leases_terms_guard)
      if (depositChange && !canEditLeaseTerms) throw new Error(STAFF_DEPOSIT_ERROR)
      const typeSwitch = (input.makePermanent ?? false) && input.periodType !== undefined && input.periodType !== input.lease.period_type
      if (typeSwitch && !canWriteInvoiceStatus && invoicesToPinType(input.lease, input.existingInvoices, input.periodType).length > 0) {
        throw new Error('Hanya pemilik/admin yang dapat mengganti jenis sewa secara tetap (tagihan lama perlu ditandai jenisnya).')
      }
      // SPEC 7.38: rent given away leaves no payment and no change for the owner to see in Cek uang
      if (inputOnly && !isAdmin && (input.discountAmount ?? 0) > 0) throw new Error(DISCOUNT_STAFF_MESSAGE)
      if (await leaseStartMoved(input.lease)) {
        await invalidate('invoices', 'leases', 'lease_addons')
        throw new Error(LEASE_DATA_CHANGED_MESSAGE)
      }
      await assertStillActive(input.lease)
      await assertExtensionFree(input)
      const draftInput: InvoiceDraftInput = {
        lease: input.lease,
        addons: input.addons,
        quantity: input.quantity,
        periodEnd: input.periodEnd,
        baseAmount: input.baseAmount,
        periodType: input.periodType,
        pricePerPeriod: input.pricePerPeriod,
        addonsAmount: input.addonsAmount,
        extraAmount: input.extraAmount,
        discountAmount: input.discountAmount,
        existingInvoices: input.existingInvoices,
        orgInvoices: input.orgInvoices,
      }
      if (inputOnly && !isAdmin && buildInvoiceDraft(draftInput).total_amount <= 0) throw new Error(INVOICE_ZERO_MESSAGE)
      const { invoice, draft } = earlier ? await continueEarlierBill(earlier, draftInput) : await insertFromDraft(draftInput, input.notes, input.invoiceId)
      // end_date follows the new invoice (SPEC 2b.10); a type/price switch made permanent updates the lease
      // terms and leaves a note (SPEC 5.2); a new agreed deposit goes in the same write (SPEC 7.12).
      const extension = extensionLeasePatch(input.lease, draft, input.makePermanent ?? false)
      const patch = depositChange ? { ...extension, deposit_amount: input.depositAmount } : extension
      if (patch) {
        try {
          if (patch.period_type !== undefined && patch.period_type !== input.lease.period_type) {
            // Old invoices storing null mean "the lease's type at the time": pin them before the lease changes.
            for (const inv of invoicesToPinType(input.lease, input.existingInvoices, patch.period_type)) {
              await repo.update('invoices', inv.id, { period_type: input.lease.period_type })
            }
          }
          await repo.update('leases', input.lease.id, patch)
          if (patch.period_type !== undefined && patch.period_type !== input.lease.period_type && input.addonAmounts) {
            // Per-period add-ons follow the new unit, so the next invoices bill them per new period.
            for (const u of addonAmountUpdates(input.addons, input.addonAmounts)) {
              await repo.update('lease_addons', u.id, { amount: u.amount })
            }
          }
        } catch (err) {
          await invalidate('invoices', 'leases', 'lease_addons')
          const detail = err instanceof Error ? err.message : 'kesalahan tak dikenal'
          throw new InvoiceIssuedError(`Tagihan ${invoice.invoice_number} sudah dibuat, tetapi data sewa gagal diperbarui: ${detail}`, invoice)
        }
      }
      await invalidate('invoices', 'leases', 'lease_addons')
      return invoice
    }

    /**
     * SPEC 7.33.2: a rent payment is never recorded twice by accident. Everything is checked on fresh rows before the first
     * write (the invoice still open with the same total and the same payments as on screen; for 'Potong jaminan' the
     * deposit held now covers the amount), so a stale screen or a second phone is refused with nothing written. Once the
     * payment row is saved the action reports success: the invoice status is derived by the database trigger anyway, so a
     * failing status sync is ignored and the tables are always invalidated. A failing excess insert is returned as
     * `excessWarning` (success with a text), not thrown.
     */
    function recordRentPayment(input: RentPaymentInput): Promise<RentPaymentResult> {
      return runAsOfflineAction('Pembayaran sewa', () => recordRentPaymentSteps(input))
    }

    async function recordRentPaymentSteps(input: RentPaymentInput): Promise<RentPaymentResult> {
      const { invoice, lease } = input
      if (invoice.status === 'void') throw new Error('Tagihan sudah dibatalkan.')
      if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('Jumlah pembayaran harus lebih dari 0.')
      const paid = paidAmountFor(invoice.id, input.payments)
      let total = invoice.total_amount
      let outstanding = Math.max(0, total - paid)
      if (outstanding <= 0) throw new Error('Tagihan ini sudah lunas.')

      const settling = input.amount < outstanding && !!input.settleWithDiscount
      if (settling && !canUpdateInvoices) throw new Error(STAFF_INVOICE_ERROR)
      // SPEC 7.38: writing off a rest is the owner's decision, not one tap of the "Hanya input" member
      if (settling && inputOnly && !isAdmin) throw new Error(SETTLE_DISCOUNT_MESSAGE)
      // more than the bill is an extra zero more often than a gift, and "other income" would hide it from the owner
      if (!settling && input.amount > outstanding && inputOnly && !isAdmin) throw new Error(EXCESS_STAFF_MESSAGE)
      // A discount changes the invoice's total (a price change): online only, so it is never queued ahead of its payment.
      // Everything below then runs with queueing off: when the connection drops after the discount, the payment is not
      // queued behind it.
      if (settling) await requireOnline(repo)
      const write = async (): Promise<RentPaymentResult> => {
        if (!settling && input.amount > outstanding && !input.excessAsOther) throw new Error(`Jumlah melebihi sisa tagihan (${formatRupiah(outstanding)}).`)

        // fresh rows, before any write (the discount below included)
        await assertInvoiceUnchanged(invoice, input.payments, settling)
        const stored = await repo.get('leases', lease.id)
        if (stored?.status === 'cancelled') {
          await invalidate('leases', 'invoices')
          throw new Error(PAYMENT_CANCELLED_MESSAGE)
        }
        if (input.method === 'deposit') {
          const leasePayments = await repo.list('payments', { where: { lease_id: lease.id } })
          const leaseExpenses = await repo.list('expenses', { where: { lease_id: lease.id } })
          const held = depositBalance(lease, leasePayments, leaseExpenses).held
          if (input.amount > held) {
            await invalidate('payments', 'expenses')
            throw new Error(`Jaminan yang dipegang hanya ${formatRupiah(held)}.`)
          }
        }

        // the photo goes first: when it cannot be uploaded, nothing is written
        const proofPath = input.proof ? await input.proof.path() : null

        let rentAmount = input.amount
        let excess = 0
        if (settling) {
          const diff = outstanding - input.amount
          total = total - diff
          await repo.update('invoices', invoice.id, {
            discount_amount: invoice.discount_amount + diff,
            total_amount: total,
          })
          outstanding = input.amount
        } else if (input.amount > outstanding) {
          excess = input.amount - outstanding
          rentAmount = outstanding
        }

        const payment = await repo.insert('payments', {
          property_id: invoice.property_id,
          invoice_id: invoice.id,
          lease_id: lease.id,
          amount: rentAmount,
          paid_at: input.paidAt,
          method: input.method,
          kind: 'rent',
          notes: input.notes,
          ...proofColumn(proofPath),
        })
        // From here on the money is recorded: nothing below may make the dialog say it failed (a second tap would pay again).
        let excessError: unknown = null
        if (excess > 0) {
          try {
            await repo.insert('payments', {
              property_id: invoice.property_id,
              invoice_id: null,
              lease_id: lease.id,
              amount: excess,
              paid_at: input.paidAt,
              method: input.method,
              kind: 'other',
              notes: `Kelebihan pembayaran ${invoice.invoice_number}${input.notes ? ` – ${input.notes}` : ''}`,
              ...proofColumn(proofPath),
            })
          } catch (err) {
            excessError = err
          }
        }
        try {
          await syncInvoiceStatus(invoice.id)
        } catch {
          // the database trigger recalculates invoices.status itself
        }
        await invalidate('payments', 'invoices')
        if (excessError) {
          return {
            payment,
            remaining: Math.max(0, outstanding - rentAmount),
            excessRecorded: 0,
            excessWarning: `Pembayaran sewa ${formatRupiah(rentAmount)} sudah dicatat, tetapi kelebihan ${formatRupiah(excess)} mungkin gagal dicatat sebagai Pemasukan Lain (${errorDetail(excessError)}). Periksa dulu di Pemasukan Lain; bila belum ada, catat kelebihannya sendiri.`,
          }
        }
        return { payment, remaining: Math.max(0, outstanding - rentAmount), excessRecorded: excess }
      }
      return settling ? runOnlineOnly(write) : write()
    }

    /**
     * Deposit money received. SPEC 7.26: on a lease made without a deposit (agreed 0), pass the total received after
     * this payment as `agreedAfter`: the agreed deposit becomes that total, for owner/admin (staff may not change lease
     * terms: their deposit is still recorded and held). A lease that already has an agreed deposit keeps it: a top-up
     * after "potong jaminan" is not a new agreement. The lease is written first, so that a failure there records no
     * money and a second try cannot record the deposit twice.
     */
    function recordDeposit(lease: Lease, amount: number, method: PaymentMethod, paidAt: string, notes: string | null, agreedAfter?: number, proof?: Proof): Promise<Payment> {
      return runAsOfflineAction('Uang jaminan', () => recordDepositSteps(lease, amount, method, paidAt, notes, agreedAfter, proof))
    }

    async function recordDepositSteps(lease: Lease, amount: number, method: PaymentMethod, paidAt: string, notes: string | null, agreedAfter?: number, proof?: Proof): Promise<Payment> {
      if (!Number.isInteger(amount) || amount <= 0) throw new Error('Jumlah harus lebih dari 0.')
      try {
        // the stored lease, not the one on screen: another device may have cancelled it, or agreed a deposit since
        const stored = await repo.get('leases', lease.id)
        if (stored?.status === 'cancelled') throw new Error(PAYMENT_CANCELLED_MESSAGE)
        const proofPath = proof ? await proof.path() : null
        if (canEditLeaseTerms && agreedAfter !== undefined && Number.isInteger(agreedAfter) && agreedAfter > 0) {
          if (stored && stored.deposit_amount === 0) await repo.update('leases', lease.id, { deposit_amount: agreedAfter })
        }
        return await repo.insert('payments', {
          property_id: lease.property_id,
          invoice_id: null,
          lease_id: lease.id,
          amount,
          paid_at: paidAt,
          method,
          kind: 'deposit',
          notes,
          ...proofColumn(proofPath),
        })
      } finally {
        await invalidate('payments', 'leases')
      }
    }

    /** Insert a charge invoice; on a duplicate number (two devices) renumber from a fresh list (SPEC 2b.11). */
    async function insertCharge(lease: Lease, input: ChargeInput, orgInvoices: Invoice[]): Promise<Invoice> {
      let numbering = orgInvoices
      for (let attempt = 0; ; attempt++) {
        try {
          return await repo.insert('invoices', chargeInvoiceRow(lease, input, numbering))
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (attempt < 2 && /Nomor tagihan sudah dipakai/i.test(msg)) {
            numbering = await repo.list('invoices')
            continue
          }
          throw err
        }
      }
    }

    /**
     * SPEC 7.31 Biaya tambahan: a one-off charge on an active or ended lease, by any member, paid now (`payWith` cash,
     * transfer or QRIS), from the held deposit ('deposit') or later (null). Everything is checked on fresh rows before
     * the first write: a lease cancelled on another device is refused, and 'deposit' needs the deposit held now to cover
     * the amount. Then the charge invoice, its payment (dated today) and the invoice status, in that order. Once the
     * invoice is saved any failure is a ChargeSavedError, so the dialog never saves the same charge twice.
     */
    function addCharge(lease: Lease, input: ChargeInput, orgInvoices: Invoice[], payWith: ChargePayWith, proof?: Proof): Promise<ChargeResult> {
      return runAsOfflineAction('Biaya tambahan', () => addChargeSteps(lease, input, orgInvoices, payWith, proof))
    }

    async function addChargeSteps(lease: Lease, input: ChargeInput, orgInvoices: Invoice[], payWith: ChargePayWith, proof?: Proof): Promise<ChargeResult> {
      try {
        const fresh = await repo.get('leases', lease.id)
        if (!fresh) throw new Error('Sewa tidak ditemukan.')
        if (fresh.status === 'cancelled') throw new Error(CHARGE_CANCELLED_MESSAGE)
        let depositHeld = 0
        if (payWith === 'deposit') {
          const leasePayments = await repo.list('payments', { where: { lease_id: fresh.id } })
          const leaseExpenses = await repo.list('expenses', { where: { lease_id: fresh.id } })
          depositHeld = depositBalance(fresh, leasePayments, leaseExpenses).held
        }
        const errors = validateCharge({ ...input, leaseStart: fresh.start_date, depositHeld, payWith })
        if (hasChargeErrors(errors)) throw new Error(errors.description ?? errors.amount ?? errors.date ?? errors.payWith)

        const proofPath = payWith && proof ? await proof.path() : null

        const invoice = await insertCharge(fresh, input, orgInvoices)
        if (!payWith) return { invoice, payment: null }
        let payment: Payment
        try {
          payment = await repo.insert('payments', {
            property_id: invoice.property_id,
            invoice_id: invoice.id,
            lease_id: fresh.id,
            amount: invoice.total_amount,
            paid_at: todayISO(),
            method: payWith,
            kind: 'rent',
            notes: CHARGE_PAYMENT_NOTE,
            ...proofColumn(proofPath),
          })
        } catch (err) {
          throw new ChargeSavedError(`Biaya tersimpan, tetapi pembayarannya gagal: ${errorDetail(err)}. Bayar dari daftar tagihan.`, invoice)
        }
        try {
          await syncInvoiceStatus(invoice.id)
        } catch (err) {
          throw new ChargeSavedError(`Biaya dan pembayarannya tersimpan, tetapi status tagihan gagal diperbarui: ${errorDetail(err)}. Muat ulang halaman.`, invoice)
        }
        return { invoice, payment }
      } finally {
        // also after a failure, so the screen shows what was saved
        await invalidate('invoices', 'payments')
      }
    }

    /**
     * `base_amount` (harga sewa of this invoice, SPEC 7.5) is optional: left out, the stored one stays. So is
     * `period_end` (the last night), `quantity` and `addons_amount`, which only a correction changes (SPEC 7.37, 7.38).
     */
    async function updateInvoice(
      invoice: Invoice,
      payments: Payment[],
      patch: { extra_amount: number; discount_amount: number; notes: string | null; base_amount?: number; addons_amount?: number; period_end?: string; quantity?: number },
    ): Promise<void> {
      if (!canUpdateInvoices) throw new Error(STAFF_INVOICE_ERROR)
      const base = patch.base_amount ?? invoice.base_amount
      const addons = patch.addons_amount ?? invoice.addons_amount
      if (patch.extra_amount < 0 || patch.discount_amount < 0 || base < 0 || addons < 0) throw new Error('Nilai tidak boleh negatif.')
      const total = base + addons + patch.extra_amount - patch.discount_amount
      if (total < 0) throw new Error('Diskon melebihi jumlah tagihan.')
      // a total of 0 reads as paid: no debt and no payment (invoices_correction_guard)
      if (!isAdmin && total <= 0 && invoice.total_amount > 0) throw new Error(INVOICE_ZERO_MESSAGE)
      // SPEC 7.31: a charge stays an amount above 0 with no rent (invoices_charge_shape_check)
      if (isChargeInvoice(invoice) && (base !== 0 || patch.extra_amount <= 0 || total <= 0)) throw new Error(CHARGE_SHAPE_MESSAGE)
      const paid = paidAmountFor(invoice.id, payments)
      if (total < paid) throw new Error(`Total tagihan tidak boleh lebih kecil dari yang sudah dibayar (${formatRupiah(paid)}).`)
      await assertInvoiceUnchanged(invoice)
      await repo.update('invoices', invoice.id, {
        ...(base !== invoice.base_amount ? { base_amount: base } : {}),
        ...(addons !== invoice.addons_amount ? { addons_amount: addons } : {}),
        ...(patch.period_end !== undefined && patch.period_end !== invoice.period_end ? { period_end: patch.period_end } : {}),
        ...(patch.quantity !== undefined && patch.quantity !== invoice.quantity ? { quantity: patch.quantity } : {}),
        extra_amount: patch.extra_amount,
        discount_amount: patch.discount_amount,
        total_amount: total,
        notes: patch.notes,
        status: deriveInvoiceStatus(total, paid, invoice.status),
      })
      await invalidate('invoices')
    }

    /** After an invoice leaves the schedule, pull end_date back to the latest remaining period_end (never before start). */
    async function shrinkLeaseEnd(lease: Lease, remaining: Invoice[]): Promise<void> {
      if (lease.status !== 'active') return
      const covered = latestCoveredThrough(remaining)
      if (covered !== null && covered < lease.end_date) await repo.update('leases', lease.id, { end_date: covered })
    }

    /** Delete one row; when the delete is refused or finds nothing, refresh the table so the screen shows the truth. */
    async function removeRow(table: OrgTableName, id: string): Promise<void> {
      try {
        await repo.remove(table, id)
      } catch (err) {
        await invalidate(table)
        throw err
      }
    }

    async function voidInvoice(invoice: Invoice, lease: Lease, leaseInvoices: Invoice[], payments: Payment[]): Promise<void> {
      if (!canEditInvoices) throw new Error(STAFF_INVOICE_ERROR)
      if (paidAmountFor(invoice.id, payments) > 0) throw new Error('Tagihan sudah memiliki pembayaran. Hapus pembayaran dulu atau kecilkan total lewat diskon.')
      await repo.update('invoices', invoice.id, { status: 'void' })
      // a charge never set the end, so removing one never moves it (SPEC 7.31)
      if (!isChargeInvoice(invoice)) await shrinkLeaseEnd(lease, leaseInvoices.filter((i) => i.id !== invoice.id))
      await invalidate('invoices', 'leases')
    }

    async function deleteInvoice(invoice: Invoice, lease: Lease, leaseInvoices: Invoice[], payments: Payment[]): Promise<void> {
      if (!canEditInvoices) throw new Error(STAFF_INVOICE_ERROR)
      if (paidAmountFor(invoice.id, payments) > 0) throw new Error('Tagihan sudah memiliki pembayaran dan tidak dapat dihapus.')
      await removeRow('invoices', invoice.id)
      if (!isChargeInvoice(invoice)) await shrinkLeaseEnd(lease, leaseInvoices.filter((i) => i.id !== invoice.id))
      await invalidate('invoices', 'leases')
    }

    /**
     * SPEC 7.5: correct a payment's amount, date, method or note (owner/admin or can_correct); the invoice status follows.
     * Checked on fresh rows: a payment corrected elsewhere since this screen loaded is refused (saving would put the old
     * figures back), and a new amount must fit what the bill, or the deposit, is now. Only changed columns are written.
     */
    async function updatePayment(payment: Payment, patch: PaymentEditPatch, ctx: PaymentEditContext): Promise<void> {
      if (!canUpdatePayments) throw new Error('Hanya pemilik/admin yang dapat mengubah pembayaran.')
      const error = validatePaymentEdit(payment, patch, { ...ctx, staffToday: isAdmin ? undefined : todayISO() })
      if (error) throw new Error(error)
      if (!isAdmin) await assertStayRuns(payment, ctx)
      const stored = await repo.get('payments', payment.id)
      if (!stored || !isSamePayment(stored, payment) || stored.invoice_id !== payment.invoice_id) {
        await invalidate('payments', 'invoices')
        throw new Error(LEASE_DATA_CHANGED_MESSAGE)
      }
      if (patch.amount !== payment.amount) {
        const now = await freshEditContext(payment, ctx)
        const refused = validatePaymentEdit(payment, patch, now)
        if (refused) {
          await invalidate('payments', 'invoices', 'expenses')
          throw new Error(refused)
        }
      }
      const changed = {
        ...(patch.amount !== payment.amount ? { amount: patch.amount } : {}),
        ...(patch.paid_at !== payment.paid_at ? { paid_at: patch.paid_at } : {}),
        ...(patch.method !== payment.method ? { method: patch.method } : {}),
        ...((patch.notes ?? null) !== (payment.notes ?? null) ? { notes: patch.notes } : {}),
      }
      try {
        if (Object.keys(changed).length > 0) await repo.update('payments', payment.id, changed)
        if (payment.invoice_id) await syncInvoiceStatus(payment.invoice_id)
      } catch (err) {
        // SPEC 7.38.2: the write was sent: a lost answer is not "not saved"
        throw markMaybeSaved(err)
      } finally {
        await invalidate('payments', 'invoices')
      }
    }

    /** SPEC 7.37.2: checked out (or cancelled) on another phone meanwhile: its payments are the owner's now. */
    async function assertStayRuns(payment: Payment, ctx: PaymentEditContext): Promise<void> {
      const leaseId = payment.lease_id ?? ctx.invoice?.lease_id ?? ctx.lease?.id
      const stay = leaseId ? await repo.get('leases', leaseId) : null
      if (!stay || stay.status === 'active') return
      await invalidate('leases', 'payments', 'invoices')
      throw new Error(PAYMENT_STAY_OVER_MESSAGE)
    }

    /** The bill and the other payments a new amount is checked against, as stored now. */
    async function freshEditContext(payment: Payment, ctx: PaymentEditContext): Promise<PaymentEditContext> {
      if (payment.invoice_id) {
        const invoice = await repo.get('invoices', payment.invoice_id)
        if (!invoice) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
        return { ...ctx, invoice, payments: await repo.list('payments', { where: { invoice_id: invoice.id } }) }
      }
      if (payment.kind !== 'deposit' || !payment.lease_id) return ctx
      const where = { lease_id: payment.lease_id }
      const [lease, payments, expenses] = await Promise.all([repo.get('leases', payment.lease_id), repo.list('payments', { where }), repo.list('expenses', { where })])
      return { ...ctx, lease, payments, expenses }
    }

    /**
     * SPEC 7.36 "Tandai sudah dicek" (owner/admin, needs the server): the photo was looked at, so every payment that
     * shares it is 'match'.
     */
    async function markProofChecked(payment: Payment, payments: Payment[]): Promise<void> {
      if (!isAdmin) throw new Error('Hanya pemilik/admin yang dapat menandai bukti bayar sudah dicek.')
      if (!payment.proof_path) return
      const sharing = payments.filter((p) => p.proof_path === payment.proof_path && p.id !== payment.id && p.proof_status !== 'match')
      try {
        for (const p of [payment, ...sharing]) await repo.update('payments', p.id, { proof_status: 'match', proof_checked_at: new Date().toISOString() })
      } finally {
        await invalidate('payments')
      }
    }

    async function deletePayment(payment: Payment): Promise<void> {
      if (!isAdmin) throw new Error('Hanya pemilik/admin yang dapat menghapus pembayaran.')
      await removeRow('payments', payment.id)
      if (payment.invoice_id) await syncInvoiceStatus(payment.invoice_id)
      await invalidate('payments', 'invoices')
    }

    /** `allocations` = settlement.rent spread over open invoices (allocateAcrossInvoices), computed before any write. */
    async function settleDeposit(
      lease: Lease,
      s: DepositSettlement,
      dateISO: string,
      allocations: Allocation[],
      proofPath: string | null,
      onSaved: (part: 'refund' | 'rent' | 'damage', amount: number) => void = () => undefined,
    ): Promise<void> {
      if (s.refund > 0) {
        await repo.insert('expenses', {
          property_id: lease.property_id,
          lease_id: lease.id,
          category: 'deposit_refund',
          amount: s.refund,
          expense_date: dateISO,
          description: 'Pengembalian uang jaminan',
          vendor: null,
          receipt_path: null,
        })
        onSaved('refund', s.refund)
      }
      for (const a of allocations) {
        await repo.insert('payments', {
          property_id: a.invoice.property_id,
          invoice_id: a.invoice.id,
          lease_id: lease.id,
          amount: a.amount,
          paid_at: dateISO,
          method: 'deposit',
          kind: 'rent',
          notes: 'Potong jaminan untuk sewa',
          ...proofColumn(proofPath),
        })
        onSaved('rent', a.amount)
        await syncInvoiceStatus(a.invoice.id)
      }
      if (s.damage > 0) {
        await repo.insert('payments', {
          property_id: lease.property_id,
          invoice_id: null,
          lease_id: lease.id,
          amount: s.damage,
          paid_at: dateISO,
          method: 'deposit',
          kind: 'other',
          notes: `Potongan jaminan: ${s.damageNotes.trim()}`,
          ...proofColumn(proofPath),
        })
        onSaved('damage', s.damage)
      }
    }

    /**
     * Re-read the lease's invoices and the payments of the touched ones right before a checkout/cancel writes. When
     * another device changed them since the screen loaded, nothing is written (leaseDataChanged, or the start date was
     * corrected meanwhile: leaseStartMoved); otherwise the fresh invoice rows are returned for the patches.
     */
    async function freshLeaseInvoices(lease: Lease, invoices: Invoice[], payments: Payment[], touched: Invoice[]): Promise<Invoice[]> {
      if (await leaseStartMoved(lease)) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
      const fresh = await repo.list('invoices', { where: { lease_id: lease.id } })
      const ids = [...new Set(touched.map((i) => i.id))]
      const freshPayments = ids.length > 0 ? await repo.list('payments', { where: { invoice_id: ids } }) : []
      if (leaseDataChanged(lease.id, invoices, payments, touched, fresh, freshPayments)) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
      return fresh
    }

    /**
     * Invoice writes of a checkout/cancel (closingInvoiceWrites: closes, then voids), all of them before any expense
     * or payment insert. A partially paid invoice is closed per decision, never voided (SPEC 2b.4).
     */
    async function closeInvoices(writes: InvoiceWrite[]): Promise<void> {
      for (const w of writes) await repo.update('invoices', w.id, w.patch)
    }

    /**
     * 'refund': one rent_refund expense (+ lease_id) per refunded invoice. Existing refunds are read fresh, so a
     * retry after a failure never records one twice and still records one an earlier attempt missed.
     */
    async function recordRentRefunds(lease: Lease, refundedNow: Invoice[], invoices: Invoice[], payments: Payment[], dateISO: string, reason: string): Promise<void> {
      if (rentRefundsToRecord(lease.id, refundedNow, invoices, payments, []).length === 0) return
      const existing = await repo.list('expenses', { where: { lease_id: lease.id, category: 'rent_refund' } })
      for (const r of rentRefundsToRecord(lease.id, refundedNow, invoices, payments, existing)) {
        await repo.insert('expenses', rentRefundExpense(lease, r.invoice, r.amount, dateISO, reason))
      }
    }

    function requireDecisions(partial: Invoice[], decisions: Record<string, PartialDecision>): void {
      for (const inv of partial) {
        if (!decisions[inv.id]) throw new Error(`Pilih penyelesaian untuk tagihan ${inv.invoice_number}.`)
      }
    }

    /** Invoices already closed by a refund ('DP dikembalikan'): recordRentRefunds may still record theirs. */
    function refundNoted(lease: Lease, invoices: Invoice[], payments: Payment[]): Invoice[] {
      return unrecordedRentRefunds(lease.id, invoices, payments, []).map((r) => r.invoice)
    }

    /**
     * SPEC 2b.5 + 7.3. Invoices whose period starts on or after the checkout date (the day the tenant leaves, so
     * that night is not theirs): unpaid -> void; partially paid -> the caller's decision (refund / forfeit) so no
     * receivable survives on an ended lease; fully paid are left as they are. Invoices starting before the checkout
     * date stay receivable and may absorb the deposit (settlement.rent). Everything is checked before the first write.
     * end_date = the last night: min(end_date, checkout_date - 1), never before start_date (cancelledLeaseEndDate);
     * screens show an ended lease's checkout_date itself.
     * The stored lease must still be running and the deposit still held: a check-out from a stale screen would end a
     * cancelled stay, or give the deposit back twice. A failure after the first saved step is a CheckoutPartialError.
     */
    async function checkout(input: CheckoutInput): Promise<void> {
      const { lease, checkoutDate, invoices, payments, settlement, partialDecisions } = input
      if (!checkoutDate) throw new Error('Tanggal checkout wajib diisi.')
      if (checkoutDate < lease.start_date) throw new Error('Tanggal checkout tidak boleh sebelum tanggal mulai sewa.')
      if (inputOnly && checkoutTooFar(checkoutDate, todayISO())) throw new Error(CHECKOUT_TOO_FAR_MESSAGE)
      const future = futureInvoicesAtCheckout(lease.id, invoices, payments, checkoutDate)
      if ((future.toVoid.length > 0 || future.partial.length > 0) && !canEditInvoices) throw new Error(STAFF_INVOICE_ERROR)
      requireDecisions(future.partial, partialDecisions)
      const closedIds = new Set([...future.toVoid, ...future.partial].map((i) => i.id))
      const open = openInvoicesSorted(lease.id, invoices, payments).filter((i) => !closedIds.has(i.id))
      const allocations = settlement.rent > 0 ? allocateAcrossInvoices(settlement.rent, open, payments) : []
      const refunded = future.partial.filter((inv) => partialDecisions[inv.id] === 'refund')
      const touched = [...future.toVoid, ...future.partial, ...allocations.map((a) => a.invoice), ...refundNoted(lease, invoices, payments)]
      const saved: string[] = []
      const rest = { ...settlement }
      let rentSaved = 0
      /** every earlier step is done and the stay itself is being ended */
      let ending = false
      try {
        const stored = await repo.get('leases', lease.id)
        if (stored?.status === 'cancelled') throw new Error(CHECKOUT_CANCELLED_MESSAGE)
        if (stored?.status === 'ended') throw new Error(CHECKOUT_ENDED_MESSAGE)
        if (stored) await assertCheckoutDayFree(stored, checkoutDate)
        const fresh = await freshLeaseInvoices(lease, invoices, payments, touched)
        const settled = settlement.refund + settlement.rent + settlement.damage
        if (settled > 0) {
          const where = { lease_id: lease.id }
          const held = depositBalance(lease, await repo.list('payments', { where }), await repo.list('expenses', { where })).held
          if (settled > held) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
        }
        const proofPath = input.proof && (allocations.length > 0 || settlement.damage > 0) ? await input.proof.path() : null
        try {
          const writes = closingInvoiceWrites(future.toVoid, future.partial, fresh, payments, partialDecisions, 'checkout')
          await closeInvoices(writes)
          if (writes.length > 0) saved.push('penutupan tagihan setelah hari check-out')
          await recordRentRefunds(lease, refunded, invoices, payments, checkoutDate, 'checkout')
          if (refunded.length > 0) saved.push('pengembalian uang sewa')
          await settleDeposit(lease, settlement, checkoutDate, allocations, proofPath, (part, amount) => {
            rest[part] -= amount
            if (part === 'refund') saved.push(`pengembalian uang jaminan ${formatRupiah(amount)}`)
            else if (part === 'damage') saved.push(`potongan jaminan untuk kerusakan ${formatRupiah(amount)}`)
            else {
              if (rentSaved > 0) saved.pop()
              rentSaved += amount
              saved.push(`potongan jaminan untuk tagihan ${formatRupiah(rentSaved)}`)
            }
          })
          ending = true
          await repo.update('leases', lease.id, {
            status: 'ended',
            checkout_date: checkoutDate,
            end_date: cancelledLeaseEndDate(lease, checkoutDate),
          })
        } catch (err) {
          // SPEC 7.38.2: these are all writes: a lost answer may hide a stored row, or the ended stay itself
          if (saved.length === 0) throw markMaybeSaved(err)
          const partly = new CheckoutPartialError(saved, rest, errorDetail(err))
          if (ending && isFetchFailure(err)) Object.assign(partly, { maybeSaved: true, message: checkoutPartialText(saved, partly.detail, true) })
          throw partly
        }
      } finally {
        // also after a failure, so the screen shows what was saved
        await invalidate('leases', 'invoices', 'payments', 'expenses')
      }
    }

    /** SPEC 2b.4: void unpaid invoices, close partial ones per decision, settle the deposit, status cancelled. */
    async function cancelLease(input: CancelInput): Promise<void> {
      const { lease, invoices, payments, partialDecisions, settlement, dateISO } = input
      if (!isAdmin) throw new Error('Hanya pemilik/admin yang dapat membatalkan sewa.')
      if (!dateISO) throw new Error('Tanggal pembatalan wajib diisi.')
      const live = invoices.filter((inv) => inv.lease_id === lease.id && inv.status !== 'void')
      const unpaid = live.filter((inv) => paidAmountFor(inv.id, payments) === 0)
      const partial = live.filter((inv) => {
        const paid = paidAmountFor(inv.id, payments)
        return paid > 0 && paid < inv.total_amount
      })
      if ((unpaid.length > 0 || partial.length > 0) && !canEditInvoices) throw new Error(STAFF_INVOICE_ERROR)
      requireDecisions(partial, partialDecisions)
      // nothing stays open on a cancelled lease: deposit for rent is refused here, before any write
      const allocations = settlement.rent > 0 ? allocateAcrossInvoices(settlement.rent, [], payments) : []
      const refunded = partial.filter((inv) => partialDecisions[inv.id] === 'refund')
      const touched = [...unpaid, ...partial, ...refundNoted(lease, invoices, payments)]
      try {
        const fresh = await freshLeaseInvoices(lease, invoices, payments, touched)
        const proofPath = input.proof && (allocations.length > 0 || settlement.damage > 0) ? await input.proof.path() : null
        await closeInvoices(closingInvoiceWrites(unpaid, partial, fresh, payments, partialDecisions, 'sewa dibatalkan'))
        await recordRentRefunds(lease, refunded, invoices, payments, dateISO, 'sewa dibatalkan')
        await settleDeposit(lease, settlement, dateISO, allocations, proofPath)
        // the cancel date is a check-out day: end_date = the night before, never below start_date (DB check constraint)
        await repo.update('leases', lease.id, { status: 'cancelled', end_date: cancelledLeaseEndDate(lease, dateISO) })
      } finally {
        await invalidate('leases', 'invoices', 'payments', 'expenses')
      }
    }

    /**
     * `opts.checkoutFollows` ("Pakai dulu", SPEC 7.24): the lease is checked out next, at the end of its paid nights, so a
     * Rencana keluar beyond them does not count against a booking of the target room.
     */
    async function moveRoom(
      lease: Lease,
      fromRoom: Room | undefined,
      toRoom: Room,
      newPrice: number | null,
      dateISO: string,
      opts: { checkoutFollows?: boolean } = {},
    ): Promise<void> {
      const priceChanged = newPrice !== null && newPrice !== lease.price_per_period
      if (priceChanged && !canEditLeaseTerms) throw new Error(STAFF_TERMS_ERROR)
      // the dialog's check (moveRoomAvailability) again on fresh rows: another phone may have booked or filled the room
      // since the screen was read, and the database guard does not check room moves (SPEC 2b.9, 7.7). A booking that
      // starts after the lease's last billed night does not block (SPEC 7.32).
      // The moving lease is read fresh too: its last billed night (or Rencana keluar) decides whether a later booking
      // fits, and another phone may have extended it, checked it out or moved it since the dialog was opened.
      const fresh = await repo.get('leases', lease.id)
      // already in the target room (a second tap while the first save was still on its way): nothing left to do
      if (fresh && fresh.status === 'active' && fresh.room_id === toRoom.id && fresh.room_id !== lease.room_id) {
        await invalidate('leases')
        return
      }
      if (!fresh || fresh.status !== 'active' || fresh.room_id !== lease.room_id) {
        await invalidate('leases', 'rooms')
        throw new Error(MOVE_LEASE_CHANGED_MESSAGE)
      }
      const target = (await repo.get('rooms', toRoom.id)) ?? toRoom
      const targetLeases = await repo.list('leases', { where: { room_id: toRoom.id } })
      const availability = moveRoomAvailability(target, targetLeases, fresh, dateISO, todayISO(), { ignorePlan: opts.checkoutFollows })
      if (availability !== 'kosong') {
        await invalidate('leases', 'rooms')
        throw new Error(`Kamar ${toRoom.name} sudah tidak kosong (${ROOM_AVAILABILITY_LABEL[availability]}). Datanya baru saja berubah di HP lain: muat ulang lalu pilih kamar lain.`)
      }
      await repo.update('leases', lease.id, {
        room_id: toRoom.id,
        // only sent when it changes: staff may move rooms but the database refuses any price change by them
        ...(priceChanged ? { price_per_period: newPrice } : {}),
        notes: appendMoveNote(fresh.notes, fromRoom?.name ?? '?', toRoom.name, dateISO),
      })
      await invalidate('leases')
    }

    async function addAddon(lease: Lease, name: string, amount: number, billing: AddonBilling): Promise<void> {
      if (!name.trim()) throw new Error('Nama add-on wajib diisi.')
      await repo.insert('lease_addons', { lease_id: lease.id, name: name.trim(), amount, billing })
      await invalidate('lease_addons')
    }

    async function removeAddon(addon: LeaseAddon): Promise<void> {
      await removeRow('lease_addons', addon.id)
      await invalidate('lease_addons')
    }

    async function updateLeaseNotes(lease: Lease, notes: string | null): Promise<void> {
      await repo.update('leases', lease.id, { notes })
      await invalidate('leases')
    }

    /**
     * SPEC 7.11 Nomor kendaraan: set the tenant's plate(s) on this lease as typed (stored as normalizePlate writes them),
     * or clear them ('' / null). Front-desk work, so staff may do it; not a lease term (leases_terms_guard ignores it). The
     * lease is read fresh first: one checked out or cancelled on another device meanwhile keeps its plate as history.
     */
    async function setVehiclePlate(lease: Lease, plate: string | null): Promise<Lease> {
      try {
        const fresh = await repo.get('leases', lease.id)
        if (!fresh) throw new Error('Sewa tidak ditemukan.')
        if (fresh.status !== 'active') throw new Error(VEHICLE_PLATE_INACTIVE_MESSAGE)
        return await repo.update('leases', lease.id, { vehicle_plate: normalizePlate(plate) })
      } finally {
        // also after a refusal, so the screen shows what is stored now
        await invalidate('leases')
      }
    }

    /**
     * SPEC 7.8 Rencana keluar: record the CHECK-OUT day the tenant said he will leave (`checkoutDay`), or clear the plan
     * (null). Front-desk work, so staff may do it; it is not a lease term: billing, end_date, the room and the price stay
     * as they are, and the checkout itself is still recorded when he leaves. The lease is read fresh first: one that was
     * checked out or cancelled on another device meanwhile is refused, and the day must be after its (fresh) start.
     * Cancelling the plan or moving it later gives nights after his billed period back to him: when another booking of
     * the room (made because the plan freed it) takes one of them, it is refused before writing, naming that booking —
     * neither LocalRepo nor the database guard watch this column.
     */
    async function setPlannedCheckout(lease: Lease, checkoutDay: string | null): Promise<Lease> {
      try {
        const fresh = await repo.get('leases', lease.id)
        if (!fresh) throw new Error('Sewa tidak ditemukan.')
        if (fresh.status !== 'active') throw new Error(PLANNED_CHECKOUT_INACTIVE_MESSAGE)
        const error = checkoutDay === null ? null : plannedCheckoutError(fresh, checkoutDay)
        if (error) throw new Error(error)
        const today = todayISO()
        const nights = plannedCheckoutHeldNights(fresh, checkoutDay, today)
        if (nights) {
          // earliest first, so the refusal names the first booking in the way (and the latest day that still works)
          const roomLeases = (await repo.list('leases', { where: { room_id: fresh.room_id } })).sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0))
          const other = overlappingLease(roomLeases, fresh.room_id, nights.from, nights.to, fresh.id)
          if (other) {
            const tenant = await repo.get('tenants', other.tenant_id).catch(() => null)
            const room = await repo.get('rooms', fresh.room_id).catch(() => null)
            throw new Error(plannedCheckoutBookedMessage(room?.name ?? null, other, tenant?.full_name ?? null, checkoutDay, nights.from, today))
          }
        }
        return await repo.update('leases', lease.id, { planned_checkout_date: checkoutDay })
      } finally {
        // also after a refusal, so the screen shows what is stored now
        await invalidate('leases')
      }
    }

    /**
     * SPEC 7.6: move an active lease (reservations included) and every one of its invoices to the right start date.
     * Staff without can_correct and ended/cancelled leases are refused before any read or write. The lease, its invoices and the room's
     * leases are read fresh; when they no longer match what the dialog previewed (redateDataChanged) nothing is written.
     * The plan is rebuilt from the fresh rows (planLeaseRedate) and written in ONE operation (repo.redateLease: the
     * redate_lease RPC online, one LocalRepo write in Mode Demo), which refuses again when the start or the invoice list
     * changed in between. Payments, amounts, numbers and statuses are never touched.
     */
    async function redateLease(input: RedateLeaseActionInput): Promise<LeaseRedatePlan> {
      if (!canEditLeaseTerms) throw new Error(REDATE_STAFF_MESSAGE)
      if (input.lease.status !== 'active') throw new Error(REDATE_INACTIVE_MESSAGE)
      try {
        const fresh = await repo.get('leases', input.lease.id)
        const freshInvoices = await repo.list('invoices', { where: { lease_id: input.lease.id } })
        if (!fresh || redateDataChanged(input.lease, input.invoices, fresh, freshInvoices)) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
        const roomLeases = await repo.list('leases', { where: { room_id: fresh.room_id } })
        const plan = planLeaseRedate(fresh, freshInvoices, input.newStart, { leases: roomLeases, tenants: input.tenants, endAt: input.endAt })
        if (plan.error) throw new Error(plan.error)
        await repo.redateLease({
          leaseId: fresh.id,
          expectedStart: fresh.start_date,
          newStart: plan.lease.start_date,
          newEnd: plan.lease.end_date,
          invoices: plan.patches,
          note: redateNoteLine(fresh.start_date, plan.lease.start_date, input.today ?? todayISO(), input.reason),
        })
        return plan
      } catch (err) {
        if (err instanceof StaleWriteError) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
        throw err
      } finally {
        // also after a refusal, so the screen shows what is stored now
        await invalidate('leases', 'invoices')
      }
    }

    /**
     * SPEC 7.37 'Koreksi harga / tanggal' (owner/admin or can_correct, needs the server). Everything is checked on fresh
     * rows before the first write; then, in this order: check-in (redateLease), the lease's price and agreed deposit, the
     * latest rent invoice, its payment (before the invoice when the total drops below what is recorded as paid), the
     * deposit payment, the lease's end, the check-out day of an ended lease (reviseCheckout) and one note line. The price
     * comes before the total and the end after the invoice's period on purpose: whatever step fails, the screen still
     * shows the old total or the old day, so correcting it again saves the rest. A failure after an earlier step was
     * saved is a CorrectionPartialError naming what was saved and what was not.
     */
    async function correctLease(input: CorrectLeaseInput): Promise<CorrectLeaseResult> {
      if (!corrects) throw new Error(CORRECTION_STAFF_MESSAGE)
      const { base, form } = input
      const { lease } = base
      if (lease.status === 'cancelled') throw new Error(CORRECTION_CANCELLED_MESSAGE)
      const today = input.today ?? todayISO()
      const done: string[] = []
      const steps: { label: string; run: () => Promise<void> }[] = []
      try {
        const fresh = await repo.get('leases', lease.id)
        const freshInvoices = await repo.list('invoices', { where: { lease_id: lease.id } })
        const freshPayments = await repo.list('payments', { where: { lease_id: lease.id } })
        const freshAddons = await repo.list('lease_addons', { where: { lease_id: lease.id } })
        if (!fresh || correctionDataChanged(base, fresh, freshInvoices, freshPayments, freshAddons)) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
        const roomLeases = await repo.list('leases', { where: { room_id: fresh.room_id } })
        const plan = planCorrection(base, form, { leases: roomLeases, tenants: input.tenants, standardRate: input.standardRate, today })
        if (plan.error) throw new Error(plan.error)
        if (plan.changes.length === 0) throw new Error(CORRECTION_NOTHING_MESSAGE)

        if (plan.newStart !== null) {
          const newStart = plan.newStart
          steps.push({
            label: 'tanggal masuk',
            run: async () => {
              await redateLease({ lease, invoices: base.invoices, newStart, reason: form.reason, tenants: input.tenants, today, endAt: plan.redateEnd ?? undefined })
            },
          })
        }

        /** the payments of the invoice as they are after the steps so far */
        let payments = base.payments
        const { invoice } = base
        const invoiceStep = async () => {
          // a moved check-in has moved this invoice's dates: update it from its fresh row
          const current = await repo.get('invoices', invoice!.id)
          if (!current) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
          const patch = plan.invoicePatch!
          await updateInvoice(current, payments, {
            base_amount: patch.base_amount,
            discount_amount: patch.discount_amount,
            addons_amount: patch.addons_amount,
            extra_amount: current.extra_amount,
            notes: current.notes,
            period_end: patch.period_end,
            quantity: patch.quantity,
          })
        }
        const paymentStep = async () => {
          const payment = editablePayment(base)!
          const current = await repo.get('invoices', invoice!.id)
          if (!current) throw new Error(LEASE_DATA_CHANGED_MESSAGE)
          const next = { ...payment, amount: plan.paymentAmount! }
          await updatePayment(
            payment,
            { amount: next.amount, paid_at: payment.paid_at, method: payment.method, notes: payment.notes },
            { invoice: current, payments: freshPayments, lease, expenses: [] },
          )
          payments = payments.map((p) => (p.id === payment.id ? next : p))
        }
        const { price_per_period, deposit_amount, end_date } = plan.leasePatch
        const terms = {
          ...(price_per_period !== undefined ? { price_per_period } : {}),
          ...(deposit_amount !== undefined ? { deposit_amount } : {}),
        }
        const termLabels = [price_per_period !== undefined ? 'harga sewa' : null, deposit_amount !== undefined ? 'deposit disepakati' : null].filter(Boolean)
        if (termLabels.length > 0) {
          steps.push({
            label: termLabels.join(', '),
            run: async () => {
              await repo.update('leases', lease.id, terms)
            },
          })
        }

        const money: { label: string; run: () => Promise<void> }[] = []
        if (plan.invoicePatch) {
          const label = form.total !== invoice!.total_amount ? 'total sewa' : 'periode tagihan'
          money.push({ label, run: invoiceStep })
        }
        if (plan.paymentAmount !== null) money.push({ label: 'uang sewa diterima', run: paymentStep })
        steps.push(...(plan.paymentFirst ? money.reverse() : money))

        if (plan.depositPaymentAmount !== null) {
          const payment = editableDeposit(base)!
          const amount = plan.depositPaymentAmount
          const patch = { amount, paid_at: payment.paid_at, method: payment.method, notes: payment.notes }
          const expenses = await repo.list('expenses', { where: { lease_id: lease.id } })
          const ctx: PaymentEditContext = { invoice: null, payments: freshPayments, lease: fresh, expenses }
          const refused = validatePaymentEdit(payment, patch, ctx)
          if (refused) throw new Error(refused)
          steps.push({ label: 'deposit diterima', run: () => updatePayment(payment, patch, ctx) })
        }

        if (end_date !== undefined) {
          steps.push({
            label: 'tanggal keluar',
            run: async () => {
              await repo.update('leases', lease.id, { end_date })
            },
          })
        }
        if (plan.newCheckout !== null) {
          const newCheckout = plan.newCheckout
          steps.push({ label: 'tanggal keluar', run: () => repo.reviseCheckout(lease.id, lease.checkout_date!, newCheckout) })
        }

        for (const step of steps) {
          try {
            await step.run()
          } catch (err) {
            // a lost answer: the step may be stored, and a second save from this sheet would be refused
            const lost = isFetchFailure(err)
            if (done.length === 0 && !lost) throw err
            throw new CorrectionPartialError(done, steps.slice(done.length).map((s) => s.label), errorDetail(err), lost)
          }
          done.push(step.label)
        }

        try {
          // the notes as stored now: redate_lease and revise_checkout add their own lines
          const stored = await repo.get('leases', lease.id)
          if (!stored) throw new Error('Sewa tidak ditemukan.')
          const line = correctionNoteLine(plan.changes, input.skipped, form.reason, today)
          await repo.update('leases', lease.id, { notes: appendLeaseNote(stored.notes, line) })
        } catch (err) {
          return { plan, noteWarning: `Perubahan sudah tersimpan, tetapi catatan koreksinya gagal ditulis: ${errorDetail(err)}.` }
        }
        return { plan }
      } finally {
        // also after a failure, so the screen shows what was saved
        await invalidate('leases', 'invoices', 'payments')
      }
    }

    /**
     * SPEC 7.38: the waitlist entry a cancelled check-in came from waits again (left 'booked' it could not be offered a
     * room any more). Never fails the cancel, which is already stored.
     */
    async function reopenWaitlist(leaseId: string): Promise<{ reopened?: string[]; reopenFailed?: boolean }> {
      try {
        const mine = (await repo.list('waitlist')).filter((w) => w.lease_id === leaseId && w.status === 'booked')
        for (const entry of mine) await repo.update('waitlist', entry.id, { status: 'waiting', lease_id: null })
        if (mine.length === 0) return {}
        await invalidate('waitlist')
        return { reopened: mine.map((w) => w.name) }
      } catch {
        return { reopenFailed: true }
      }
    }

    /**
     * What cancel_mistaken_checkin would have answered, when the stay shows that it did cancel (its answer got lost, or
     * the tap after that one was refused); null when the stay does not show it, or cannot be read.
     */
    async function cancelledAlready(leaseId: string): Promise<CancelCheckinResult | null> {
      try {
        const stored = await repo.get('leases', leaseId)
        if (stored?.status !== 'cancelled' || !stored.notes?.includes(CANCEL_CHECKIN_NOTE)) return null
        const payments = await repo.list('payments', { where: { lease_id: leaseId } })
        const expenses = await repo.list('expenses', { where: { lease_id: leaseId } })
        const invoices = await repo.list('invoices', { where: { lease_id: leaseId } })
        // as the database counts it: a deposit deduction is the same money a second time
        const received = payments.reduce((sum, p) => (p.method === 'deposit' ? sum : sum + p.amount), 0)
        const refunded = expenses.reduce((sum, e) => (e.category === 'deposit_refund' || e.category === 'rent_refund' ? sum + e.amount : sum), 0)
        return { payments_kept: payments.length, amount_kept: Math.max(0, received - refunded), invoices_voided: invoices.filter((i) => i.status === 'void').length }
      } catch {
        return null
      }
    }

    /**
     * SPEC 7.38 'Batalkan check-in ini': a check-in entered by mistake (owner/admin or can_correct, needs the server).
     * The database cancels the stay and voids its invoices without any payment; every payment stays.
     */
    async function cancelMistakenCheckin(lease: Lease): Promise<CancelCheckinResult & { reopened?: string[]; reopenFailed?: boolean }> {
      if (!corrects) throw new Error(CANCEL_CHECKIN_STAFF_MESSAGE)
      if (!isAdmin && checkinTooOldToCancel(lease, todayISO())) throw new Error(CANCEL_CHECKIN_TOO_OLD_MESSAGE)
      try {
        let result: CancelCheckinResult
        try {
          result = await repo.cancelMistakenCheckin(lease.id, lease.start_date)
        } catch (err) {
          const done = await cancelledAlready(lease.id)
          if (!done) throw isFetchFailure(err) ? new CancelUnsureError() : err
          result = done
        }
        return { ...result, ...(await reopenWaitlist(lease.id)) }
      } finally {
        // also after a refusal, so the screen shows what is stored now
        await invalidate('leases', 'invoices', 'payments')
      }
    }

    return {
      isAdmin,
      canWriteInvoiceStatus,
      canEditInvoices,
      canUpdateInvoices,
      canUpdatePayments,
      canEditLeaseTerms,
      syncInvoiceStatus,
      insertFromDraft,
      issueInvoice,
      recordRentPayment,
      recordDeposit,
      addCharge,
      updateInvoice: gated(updateInvoice),
      voidInvoice: gated(voidInvoice),
      deleteInvoice: gated(deleteInvoice),
      updatePayment: gated(updatePayment),
      deletePayment: gated(deletePayment),
      markProofChecked: gated(markProofChecked),
      /** SPEC 7.36: a "Hanya input" member records no payment without a proof photo */
      proofRequired: inputOnly === true,
      /** one tap that records payments with `photo` (see proofUpload.withProof) */
      withProof: <T>(label: string, photo: File | null, save: (proof?: Proof) => Promise<T>) => withProof(repo, label, photo, save, () => invalidate('payments')),
      checkout: gated(checkout),
      cancelLease: gated(cancelLease),
      moveRoom: gated(moveRoom),
      addAddon: gated(addAddon),
      removeAddon: gated(removeAddon),
      updateLeaseNotes: gated(updateLeaseNotes),
      setVehiclePlate: gated(setVehiclePlate),
      setPlannedCheckout: gated(setPlannedCheckout),
      redateLease: gated(redateLease),
      correctLease: gated(correctLease),
      cancelMistakenCheckin: gated(cancelMistakenCheckin),
    }
  }, [repo, role, inputOnly, canCorrect, invalidate])
}

export type LeaseActions = ReturnType<typeof useLeaseActions>

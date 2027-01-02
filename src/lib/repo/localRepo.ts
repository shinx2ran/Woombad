import type { Insert, Row, TableName, Update } from '../../types/db'
import { KTP_SCAN_ENGINES, TABLE_NAMES } from '../../types/db'
import { newId } from '../ids'
import { applyListOptions } from './listOptions'
import type { CancelCheckinResult, CreatedInvitation, InvitationAccess, ListOptions, RedateLeaseInput, Repo, StorageBucket } from './types'
import {
  CHECKOUT_DATE_REQUIRED_MESSAGE,
  CHECKOUT_TOO_FAR_MESSAGE,
  DEDUCTION_TOO_HIGH_MESSAGE,
  DEPOSIT_BELOW_USED_MESSAGE,
  DEPOSIT_REFUND_TOO_HIGH_MESSAGE,
  EXPENSE_DATE_FUTURE_MESSAGE,
  EXPENSE_DATE_TOO_OLD_MESSAGE,
  INVOICE_CANCELLED_STAY_MESSAGE,
  INVOICE_ZERO_MESSAGE,
  PAYMENT_METHOD_OTHER_NEW_MESSAGE,
  PAYMENT_OTHER_STAY_MESSAGE,
  REFUND_TOO_FAR_MESSAGE,
  RENT_REFUND_TOO_HIGH_MESSAGE,
  checkoutTooFar,
  LEASE_CANCELLED_STAFF_MESSAGE,
  LEASE_CANCEL_STAFF_MESSAGE,
  LEASE_END_AFTER_CHECKOUT_MESSAGE,
  LEASE_REOPEN_STAFF_MESSAGE,
  PAYMENT_DATE_FUTURE_MESSAGE,
  LEASE_ENTRY_DAY_STAFF_MESSAGE,
  PAYMENT_DATE_TOO_OLD_MESSAGE,
  PAYMENT_STAY_OVER_MESSAGE,
  newPaymentDateTooOld,
  paymentDateTooOld,
  CODE_ALPHABET,
  DELETE_DENIED_MESSAGE,
  IN_USE_MESSAGE,
  KOS_HELD_BY_MEMBER_MESSAGE,
  LEASE_OVERLAP_MESSAGE,
  PLANNED_CHECKOUT_BEFORE_START_MESSAGE,
  REDATE_BAD_PERIOD_MESSAGE,
  REDATE_END_BEFORE_START_MESSAGE,
  REDATE_INACTIVE_MESSAGE,
  REDATE_INCOMPLETE_MESSAGE,
  REDATE_NOT_FOUND_MESSAGE,
  REDATE_OVERLAP_MESSAGE,
  REDATE_SAME_DATE_MESSAGE,
  REVISE_CHECKOUT_BEFORE_START_MESSAGE,
  REVISE_CHECKOUT_FUTURE_MESSAGE,
  REVISE_CHECKOUT_INCOMPLETE_MESSAGE,
  REVISE_CHECKOUT_NOT_ENDED_MESSAGE,
  REVISE_CHECKOUT_SAME_DATE_MESSAGE,
  REVISE_CHECKOUT_STALE_MESSAGE,
  StaleWriteError,
  CANCEL_CHECKIN_INCOMPLETE_MESSAGE,
  CANCEL_CHECKIN_NOTE,
  CANCEL_CHECKIN_NOT_ACTIVE_MESSAGE,
  CANCEL_CHECKIN_STALE_MESSAGE,
  UPDATE_DENIED_MESSAGE,
  VOID_PAID_INVOICE_MESSAGE,
  formatCode,
  CHARGE_SHAPE_MESSAGE,
} from './types'
import type { Expense, Invoice, Lease, MemberRole, Payment, WaitlistEntry } from '../../types/db'
import { HISTORY_INCOME_STATUSES, PERIOD_TYPES, SCAN_OUTCOMES, WAITLIST_STATUSES } from '../../types/db'
import { checkoutAddedNights, guardedNights, leaseOverlaps, overlappingLease } from '../../domain/occupancy'
import { formatDate, todayISO } from '../format'
import { addDaysISO } from '../../domain/period'

export const STORAGE_KEY = 'woombad.local.db.v1'

/** the month names of the note lines the database writes */
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des']

/** history_income has no insert right for members online (SPEC 7.34.1: an operator imports the rows with SQL). */
export const HISTORY_INSERT_DENIED_MESSAGE = 'Data historis tidak dapat ditambahkan dari aplikasi. Minta operator mengimpornya.'
/** The CHECK constraint history_income_remark_check: a row that is not counted needs a reason. */
export const HISTORY_REMARK_REQUIRED_MESSAGE = 'Alasan wajib diisi bila baris tidak berstatus Dihitung.'

type Db = { [K in TableName]: Row<K>[] }

function emptyDb(): Db {
  const db = {} as Db
  for (const t of TABLE_NAMES) (db as Record<string, unknown[]>)[t] = []
  return db
}

function loadDb(): Db {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return emptyDb()
    const parsed = JSON.parse(raw) as Partial<Db>
    const db = emptyDb()
    for (const t of TABLE_NAMES) {
      const rows = parsed[t]
      if (Array.isArray(rows)) (db as Record<string, unknown[]>)[t] = rows.map((r) => withColumnDefaults(t, r as unknown as Record<string, unknown>))
    }
    return db
  } catch {
    // keep unreadable data for recovery; the demo seed would otherwise overwrite it on start
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
      if (raw) globalThis.localStorage?.setItem(`${STORAGE_KEY}.corrupt`, raw)
    } catch {
      // storage blocked or full
    }
    return emptyDb()
  }
}

/** Columns added after the first release default to null (like a DB migration) for rows stored earlier. */
const COLUMN_DEFAULTS: Partial<Record<TableName, Record<string, unknown>>> = {
  invoices: { period_type: null, invoice_type: 'rent' },
  invitations: { label: null, expires_at: '2099-12-31T00:00:00.000Z', accepted_by: null },
  tenants: { id_type: 'ktp', id_number: null, nationality: null },
  payments: { created_by: null },
  expenses: { lease_id: null, created_by: null },
  properties: { payment_info: null, logo_path: null },
  leases: { planned_checkout_date: null, vehicle_plate: null },
  organizations: { claude_credit_monthly_usd: 100, claude_credit_renewal_day: 1, ktp_scan_engine: 'claude' },
  intake_messages: { payload: null },
}

function withColumnDefaults(table: TableName, row: Record<string, unknown>): Record<string, unknown> {
  const defaults = COLUMN_DEFAULTS[table]
  if (!defaults) return row
  const next = { ...row }
  for (const [k, v] of Object.entries(defaults)) if (next[k] === undefined) next[k] = v
  return next
}

function saveDb(db: Db) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(db))
  } catch (err) {
    console.error('Gagal menyimpan data lokal', err)
    throw new Error('Penyimpanan browser penuh atau tidak tersedia.')
  }
}

const rec = (r: unknown) => r as Record<string, unknown>

/**
 * Browser-only persistence (localStorage). Used for "Mode Demo" when Supabase is not configured,
 * and for unit tests. Data never leaves the device.
 */
const ONLY_STAFF_ONE_KOS_MESSAGE = 'Hanya staf yang bisa dibatasi ke satu kos.'

/** A code that was used, or that expired an hour ago or more: it gives nobody anything any more. */
function isDeadCode(invitation: { accepted_at: string | null; expires_at: string }): boolean {
  return Boolean(invitation.accepted_at) || Date.parse(invitation.expires_at) < Date.now() - 60 * 60 * 1000
}

export interface LocalRepoOptions {
  /** the device's today ('YYYY-MM-DD') for the double-booking guard; tests pin it */
  today?: () => string
  /**
   * false = work purely in memory: no write touches localStorage. The offline write queue (SPEC 7.35 phase 2) runs
   * the same guards and defaults on a throwaway copy of the mirror this way. Default true (Mode Demo unchanged).
   */
  persist?: boolean
}

export class LocalRepo implements Repo {
  readonly mode = 'local' as const
  private db: Db
  private readonly today: () => string
  private readonly persist: boolean

  constructor(initial?: Db, options: LocalRepoOptions = {}) {
    this.db = initial ?? loadDb()
    this.today = options.today ?? (() => todayISO())
    this.persist = options.persist ?? true
  }

  /** The one place a write reaches localStorage; a no-op for an in-memory instance. */
  private save(): void {
    if (this.persist) saveDb(this.db)
  }

  /** Replace everything (used by demo seeding / reset). */
  replaceAll(db: Db) {
    this.db = db
    this.save()
  }

  snapshot(): Db {
    return JSON.parse(JSON.stringify(this.db)) as Db
  }

  isEmpty(): boolean {
    return TABLE_NAMES.every((t) => this.db[t].length === 0)
  }

  async list<T extends TableName>(table: T, opts: ListOptions<Row<T>> = {}): Promise<Row<T>[]> {
    return applyListOptions(this.db[table] as Row<T>[], opts)
  }

  async get<T extends TableName>(table: T, id: string): Promise<Row<T> | null> {
    const row = (this.db[table] as Row<T>[]).find((r) => r.id === id)
    return row ? { ...row } : null
  }

  async insert<T extends TableName>(table: T, row: Insert<T>): Promise<Row<T>> {
    const [created] = await this.insertMany(table, [row])
    return created
  }

  async insertMany<T extends TableName>(table: T, rows: Insert<T>[]): Promise<Row<T>[]> {
    // no insert right online, so nothing is stored (the check comes before any row is built)
    if (table === 'history_income') throw new Error(HISTORY_INSERT_DENIED_MESSAGE)
    const now = new Date().toISOString()
    const created = rows.map((row) => {
      // the database fills a column's default on insert; so does Mode Demo (invoice_type 'rent', SPEC 7.31, ...)
      const full = {
        ...withColumnDefaults(table, row as unknown as Record<string, unknown>),
        id: (row as { id?: string }).id ?? newId(),
        created_at: (row as { created_at?: string }).created_at ?? now,
      } as Record<string, unknown>
      if (hasUpdatedAt(table)) full.updated_at = (row as { updated_at?: string }).updated_at ?? now
      // payments_proof_insert: a new payment with a proof photo waits to be checked, whatever the caller claimed
      if (table === 'payments' && full.proof_path) Object.assign(full, { proof_status: 'pending', proof_note: null, proof_checked_at: null })
      if (table === 'payments' || table === 'expenses') this.guardNewMoneyOfStaff(table, full, now)
      // leases_entry_time: the entry day limits cancelMistakenCheckin
      if (table === 'leases' && this.isStaff(String(full.org_id))) full.created_at = now
      if (table === 'waitlist') return withWaitlistDefaults(full) as unknown as Row<T>
      return full as unknown as Row<T>
    })
    // the database checks every row before any of them is stored (one statement): so does this
    if (table === 'leases') {
      const seen = [...this.db.leases]
      for (const row of created as unknown as Lease[]) {
        assertLeaseRow(row)
        this.assertNoDoubleBooking(null, row, seen)
        seen.push(row)
      }
    }
    if (table === 'payments') for (const [i, row] of (created as unknown as Payment[]).entries()) this.guardDeduction(row, (created as unknown as Payment[]).slice(0, i))
    if (table === 'expenses') for (const [i, row] of (created as unknown as Expense[]).entries()) this.guardRefund(row, (created as unknown as Expense[]).slice(0, i))
    if (table === 'invoices') {
      for (const row of created as unknown as Invoice[]) {
        if (this.isStaff(row.org_id) && this.isCancelled(row.lease_id)) throw new Error(INVOICE_CANCELLED_STAY_MESSAGE)
        if (this.isInputOnly(row.org_id) && row.total_amount <= 0) throw new Error(INVOICE_ZERO_MESSAGE)
      }
    }
    if (table === 'waitlist') for (const row of created as unknown as WaitlistEntry[]) assertWaitlistRow(row)
    if (table === 'scan_usage') for (const row of created) assertScanUsageRow(rec(row))
    if (table === 'intake_messages') for (const row of created) assertIntakeMessageRow(rec(row))
    if (table === 'invoices') for (const row of created) assertInvoiceRow(rec(row))
    ;(this.db[table] as Row<T>[]).push(...created)
    this.save()
    return created.map((r) => ({ ...r }))
  }

  async update<T extends TableName>(table: T, id: string, patch: Update<T>, orgId?: string): Promise<Row<T>> {
    const rows = this.db[table] as Row<T>[]
    const idx = rows.findIndex((r) => r.id === id && (!orgId || rec(r).org_id === orgId))
    // intake_messages: no update right online (SPEC 7.36)
    if (idx < 0 || table === 'intake_messages') throw new Error(UPDATE_DENIED_MESSAGE)
    // invoices_void_guard: an invoice with rent payments cannot be voided
    if (table === 'invoices' && rec(patch).status === 'void' && rec(rows[idx]).status !== 'void' && this.db.payments.some((p) => p.invoice_id === id && p.kind === 'rent')) {
      throw new Error(VOID_PAID_INVOICE_MESSAGE)
    }
    const next = { ...rows[idx], ...patch } as Record<string, unknown>
    if (table === 'invoices') this.guardInvoiceOfCancelled(rows[idx] as unknown as Invoice, next as unknown as Invoice)
    if (table === 'payments') this.guardPayment(rows[idx] as unknown as Payment, next as unknown as Payment)
    if (table === 'leases') {
      this.guardLeaseForStaff(rows[idx] as unknown as Lease, next as unknown as Lease)
      assertLeaseRow(next as unknown as Lease)
      this.assertNoDoubleBooking(rows[idx] as unknown as Lease, next as unknown as Lease, this.db.leases)
    }
    if (table === 'waitlist') assertWaitlistRow(next as unknown as WaitlistEntry)
    if (table === 'organizations') assertOrganizationRow(next)
    if (table === 'invoices') assertInvoiceRow(next)
    // scan_usage is append-only (online: no UPDATE right even for the secret key)
    if (table === 'scan_usage') throw new Error(UPDATE_DENIED_MESSAGE)
    // history_income: the column grant covers only status and remark (SPEC 7.34.1). The database refuses a patch that
    // names any other column, even with the value already stored, so this does too.
    if (table === 'history_income') {
      for (const column of Object.keys(patch as Record<string, unknown>)) {
        if (column !== 'status' && column !== 'remark') throw new Error(UPDATE_DENIED_MESSAGE)
      }
      assertHistoryIncomeRow(next)
    }
    if (hasUpdatedAt(table)) next.updated_at = new Date().toISOString()
    rows[idx] = next as unknown as Row<T>
    this.save()
    return { ...rows[idx] }
  }

  async remove<T extends TableName>(table: T, id: string, orgId?: string): Promise<void> {
    const rows = this.db[table] as Row<T>[]
    // no delete right online, not even for owners (SPEC 7.34.1)
    if (table === 'history_income') throw new Error(DELETE_DENIED_MESSAGE)
    // nor for chat messages: only the database's 60-day job removes them (SPEC 7.36)
    if (table === 'intake_messages') throw new Error(DELETE_DENIED_MESSAGE)
    const idx = rows.findIndex((r) => r.id === id && (!orgId || rec(r).org_id === orgId))
    // like SupabaseRepo: deleting nothing is an error, never a silent success
    if (idx < 0) throw new Error(DELETE_DENIED_MESSAGE)
    if (this.isReferenced(table, id)) throw new Error(IN_USE_MESSAGE)
    if (table === 'properties' && this.isHeldByMember(id)) throw new Error(KOS_HELD_BY_MEMBER_MESSAGE)
    rows.splice(idx, 1)
    // history_income -> properties: ON DELETE SET NULL (and never blocks the delete)
    if (table === 'properties') {
      this.db.history_income = this.db.history_income.map((h) => (h.property_id === id ? { ...h, property_id: null } : h))
    }
    // properties_release_dead_codes: a used or expired code does not keep its kos from being deleted
    if (table === 'properties') {
      this.db.invitations = this.db.invitations.map((i) => (i.property_id === id ? { ...i, property_id: null } : i))
    }
    // waitlist -> properties / leases: ON DELETE SET NULL (property_id) / (lease_id)
    if (table === 'properties' || table === 'leases') {
      const column = table === 'properties' ? 'property_id' : 'lease_id'
      this.db.waitlist = this.db.waitlist.map((w) => (w[column] === id ? { ...w, [column]: null } : w))
    }
    this.save()
  }

  /** Mode Demo has one member, the first of the org (useOrg); nobody there yet counts as the owner */
  private isStaff(orgId: string): boolean {
    return this.db.organization_members.find((m) => m.org_id === orgId)?.role === 'staff'
  }

  /** public.is_input_only */
  private isInputOnly(orgId: string): boolean {
    return this.isStaff(orgId) && this.db.organization_members.find((m) => m.org_id === orgId)?.input_only === true
  }

  /**
   * public.payments_proof_insert and public.expenses_entry_time: no payment dated ahead (nor, for a "Hanya input" member, a
   * year typed wrong, an expense too, except money returned at a check-out), and the entry time is not the caller's
   */
  private guardNewMoneyOfStaff(table: 'payments' | 'expenses', row: Record<string, unknown>, now: string): void {
    if (!this.isStaff(String(row.org_id))) return
    if (table === 'payments' && row.method !== 'deposit' && String(row.paid_at).slice(0, 10) > addDaysISO(this.today(), 1)) throw new Error(PAYMENT_DATE_FUTURE_MESSAGE)
    if (table === 'payments' && row.method !== 'deposit' && this.isInputOnly(String(row.org_id)) && newPaymentDateTooOld(String(row.paid_at).slice(0, 10), this.today())) throw new Error(PAYMENT_DATE_TOO_OLD_MESSAGE)
    if (table === 'expenses' && this.isInputOnly(String(row.org_id)) && row.category !== 'deposit_refund' && row.category !== 'rent_refund') {
      const day = String(row.expense_date).slice(0, 10)
      if (day > addDaysISO(this.today(), 1)) throw new Error(EXPENSE_DATE_FUTURE_MESSAGE)
      if (newPaymentDateTooOld(day, this.today())) throw new Error(EXPENSE_DATE_TOO_OLD_MESSAGE)
    }
    row.created_at = now
  }

  /** the stay a payment belongs to: its own, or that of the bill it pays */
  private stayOf(p: Pick<Payment, 'lease_id' | 'invoice_id'>): string | null {
    return p.lease_id ?? this.db.invoices.find((i) => i.id === p.invoice_id)?.lease_id ?? null
  }

  /** uang jaminan of a stay still held: received, minus deducted, minus given back; rows named in `without` are left out */
  private depositHeld(stay: string | null, without: string, morePayments: readonly Payment[] = [], moreExpenses: readonly Expense[] = []): number {
    if (stay === null) return 0
    let held = 0
    for (const p of [...this.db.payments, ...morePayments]) {
      if (p.id === without || this.stayOf(p) !== stay) continue
      if (p.kind === 'deposit') held += p.amount
      else if (p.method === 'deposit') held -= p.amount
    }
    for (const e of [...this.db.expenses, ...moreExpenses]) if (e.id !== without && e.lease_id === stay && e.category === 'deposit_refund') held -= e.amount
    return held
  }

  /** public.expenses_entry_time, "Hanya input" only: money given back is at most what was received for that stay */
  private guardRefund(row: Expense, earlier: readonly Expense[]): void {
    if ((row.category !== 'deposit_refund' && row.category !== 'rent_refund') || !this.isInputOnly(row.org_id)) return
    if (checkoutTooFar(String(row.expense_date).slice(0, 10), this.today())) throw new Error(REFUND_TOO_FAR_MESSAGE)
    if (row.category === 'deposit_refund') {
      if (row.amount > this.depositHeld(row.lease_id, row.id, [], earlier)) throw new Error(DEPOSIT_REFUND_TOO_HIGH_MESSAGE)
      return
    }
    let left = 0
    for (const p of this.db.payments) if (row.lease_id !== null && p.kind === 'rent' && this.stayOf(p) === row.lease_id) left += p.amount
    for (const e of [...this.db.expenses, ...earlier]) if (e.id !== row.id && e.lease_id === row.lease_id && e.category === 'rent_refund') left -= e.amount
    if (row.amount > left) throw new Error(RENT_REFUND_TOO_HIGH_MESSAGE)
  }

  /**
   * public.payments_proof_insert: a payment belongs to the stay of the bill it pays (all staff); "Hanya input" only: no
   * method 'other', and a deduction within the deposit held. `earlier`
   * = the rows before it in the same insert; a row with its own id (a repeat) is left out.
   */
  private guardDeduction(row: Payment, earlier: readonly Payment[]): void {
    const billed = this.stayOf({ lease_id: null, invoice_id: row.invoice_id })
    if (this.isStaff(row.org_id) && row.lease_id && billed && row.lease_id !== billed) throw new Error(PAYMENT_OTHER_STAY_MESSAGE)
    if ((row.method !== 'other' && row.method !== 'deposit') || !this.isInputOnly(row.org_id)) return
    if (row.method === 'other') throw new Error(PAYMENT_METHOD_OTHER_NEW_MESSAGE)
    if (row.kind === 'deposit' || row.amount > this.depositHeld(this.stayOf(row), row.id, earlier)) throw new Error(DEDUCTION_TOO_HIGH_MESSAGE)
  }

  private isCancelled(leaseId: string): boolean {
    return this.db.leases.find((l) => l.id === leaseId)?.status === 'cancelled'
  }

  /** public.invoices_correction_guard: of a cancelled stay only the status and the notes of a bill change, for staff */
  private guardInvoiceOfCancelled(before: Invoice, after: Invoice): void {
    if (!this.isStaff(before.org_id) || !this.isCancelled(before.lease_id)) return
    const free = ['status', 'notes', 'updated_at']
    if (Object.keys(after).some((k) => !free.includes(k) && (rec(after)[k] ?? null) !== (rec(before)[k] ?? null))) throw new Error(LEASE_CANCELLED_STAFF_MESSAGE)
  }

  /**
   * public.leases_terms_guard (SPEC 7.37.2): staff never cancel a lease with a plain write, a cancelled lease stays as it
   * is, an ended one stays ended with its check-out day between its start and today, and the day a lease was entered stays
   */
  private guardLeaseForStaff(before: Lease, after: Lease): void {
    if (!this.isStaff(before.org_id)) return
    if (before.status === 'ended') this.guardEndedLease(before, after)
    if (after.status === 'cancelled' && before.status !== 'cancelled') throw new Error(LEASE_CANCEL_STAFF_MESSAGE)
    const keys = ['status', 'checkout_date', 'end_date', 'start_date', 'price_per_period', 'deposit_amount', 'period_type'] as const
    if (before.status === 'cancelled' && keys.some((k) => (after[k] ?? null) !== (before[k] ?? null))) throw new Error(LEASE_CANCELLED_STAFF_MESSAGE)
    if (before.status === 'active' && after.status === 'ended' && after.checkout_date && this.isInputOnly(before.org_id) && checkoutTooFar(after.checkout_date, this.today())) throw new Error(CHECKOUT_TOO_FAR_MESSAGE)
    if (before.status === 'active' && after.status === 'ended') {
      if (!after.checkout_date) throw new Error(CHECKOUT_DATE_REQUIRED_MESSAGE)
      if (after.checkout_date < after.start_date) throw new Error(REVISE_CHECKOUT_BEFORE_START_MESSAGE)
    }
    if (after.created_at !== before.created_at) throw new Error(LEASE_ENTRY_DAY_STAFF_MESSAGE)
  }

  private guardEndedLease(before: Lease, after: Lease): void {
    if (after.status !== 'ended') throw new Error(LEASE_REOPEN_STAFF_MESSAGE)
    if (after.start_date !== before.start_date) throw new Error(REDATE_INACTIVE_MESSAGE)
    const old = before.checkout_date ?? null
    const out = after.checkout_date ?? null
    if (out !== old) {
      if (!isISODate(out)) throw new Error(REVISE_CHECKOUT_INCOMPLETE_MESSAGE)
      if (out < after.start_date) throw new Error(REVISE_CHECKOUT_BEFORE_START_MESSAGE)
      if (out > this.today() && (!old || out > old)) throw new Error(REVISE_CHECKOUT_FUTURE_MESSAGE)
      // without a recorded check-out day it held the room until its last night
      const left = old ?? addDaysISO(before.end_date, 1)
      if (out > left && this.addedNightsTaken(before, left, out)) throw new Error(LEASE_OVERLAP_MESSAGE)
    }
    if (after.end_date !== before.end_date) {
      const last = out ? addDaysISO(out, -1) : before.end_date
      if (after.end_date > (last > after.start_date ? last : after.start_date)) throw new Error(LEASE_END_AFTER_CHECKOUT_MESSAGE)
    }
  }

  /** the nights [old, next - 1] a later check-out day adds to an ended lease: every other non-cancelled lease of the room counts, past ones too */
  private addedNightsTaken(lease: Lease, old: string, next: string): boolean {
    const firstAdded = old > lease.start_date ? old : lease.start_date
    return this.db.leases.some((o) => {
      if (o.room_id !== lease.room_id || o.id === lease.id || o.status === 'cancelled') return false
      const last = o.status === 'ended' && o.checkout_date ? addDaysISO(o.checkout_date, -1) : o.end_date
      return last >= o.start_date && o.start_date < next && last >= firstAdded
    })
  }

  /**
   * public.payments_correction_guard (only while the stay runs, a deposit not below what was used of it, and the lower
   * limit of paid_at) and payments_proof_guard
   * (when a result is taken back)
   */
  private guardPayment(before: Payment, after: Payment): void {
    const staff = this.isStaff(before.org_id)
    if (staff) {
      const billed = before.invoice_id ? this.db.invoices.find((i) => i.id === before.invoice_id)?.lease_id : null
      if (this.db.leases.some((l) => (l.id === before.lease_id || l.id === billed) && l.status !== 'active')) throw new Error(PAYMENT_STAY_OVER_MESSAGE)
    }
    if (staff && before.kind === 'deposit' && after.amount < before.amount && this.depositHeld(this.stayOf(before), before.id) + after.amount < 0) throw new Error(DEPOSIT_BELOW_USED_MESSAGE)
    if (staff && paymentDateTooOld(before, after.paid_at)) throw new Error(PAYMENT_DATE_TOO_OLD_MESSAGE)
    const moved = after.method !== before.method || after.paid_at !== before.paid_at
    if ((after.amount !== before.amount || (staff && before.proof_status === 'match' && moved)) && after.proof_path && after.proof_status === before.proof_status) {
      Object.assign(after, { proof_status: 'pending', proof_note: null, proof_checked_at: null })
    }
  }

  /**
   * public.leases_overlap_guard (SPEC 7.7) with the device's today: a new active lease, or an extension of one, must not
   * take a future night another lease of the room already holds. `others` are the leases to check against.
   * For staff a lease made active again is a new one, a moved start follows the rule of redateLease, and a check-out day
   * adds no night somebody else holds.
   */
  private assertNoDoubleBooking(before: Lease | null, after: Lease, others: readonly Lease[]): void {
    if (before?.status === 'active' && after.status === 'ended' && this.isStaff(after.org_id)) {
      const added = checkoutAddedNights(before, after.checkout_date ?? addDaysISO(after.end_date, 1), this.today())
      if (added && overlappingLease(others, after.room_id, added.from, added.to, after.id)) throw new Error(LEASE_OVERLAP_MESSAGE)
      return
    }
    if (before && after.status === 'active' && this.isStaff(after.org_id)) {
      if (before.status !== 'active') return this.assertNoDoubleBooking(null, after, others)
      if (after.start_date !== before.start_date) {
        const history = (o: Lease) => after.room_id === before.room_id && leaseOverlaps([o], before.room_id, before.start_date, before.end_date, before.id)
        if (leaseOverlaps(others.filter((o) => !history(o)), after.room_id, after.start_date, after.end_date, after.id)) throw new Error(LEASE_OVERLAP_MESSAGE)
        return
      }
    }
    const nights = guardedNights(before, after, this.today())
    if (nights && overlappingLease(others, after.room_id, nights.from, nights.to, after.id)) throw new Error(LEASE_OVERLAP_MESSAGE)
  }

  /** Mirror the database's ON DELETE RESTRICT rules so demo mode behaves like online mode. */
  private isReferenced(table: TableName, id: string): boolean {
    switch (table) {
      case 'properties':
        return (
          this.db.rooms.some((r) => r.property_id === id) ||
          this.db.leases.some((r) => r.property_id === id) ||
          this.db.invoices.some((r) => r.property_id === id) ||
          this.db.payments.some((r) => r.property_id === id)
        )
      case 'rooms':
      case 'tenants':
        return this.db.leases.some((l) => (table === 'rooms' ? l.room_id : l.tenant_id) === id)
      case 'leases':
        return (
          this.db.invoices.some((i) => i.lease_id === id) ||
          this.db.payments.some((p) => p.lease_id === id) ||
          this.db.expenses.some((e) => e.lease_id === id)
        )
      case 'invoices':
        return this.db.payments.some((p) => p.invoice_id === id)
      default:
        return false
    }
  }

  /** SPEC 7.41: ON DELETE RESTRICT too; deleting a kos must never widen a member's access to all kos */
  private isHeldByMember(propertyId: string): boolean {
    return (
      this.db.organization_members.some((r) => r.property_id === propertyId) ||
      this.db.invitations.some((r) => r.property_id === propertyId && !isDeadCode(r))
    )
  }

  async ensureMembership(user: { id: string; email: string | null }): Promise<string> {
    const [org] = this.db.organizations
    if (!org) throw new Error('Data demo belum tersedia.')
    if (!this.db.organization_members.some((m) => m.org_id === org.id && m.user_id === user.id)) {
      await this.insert('organization_members', { org_id: org.id, user_id: user.id, email: user.email, role: 'owner' })
    }
    return org.id
  }

  async uploadFile(_bucket: StorageBucket, _path: string, _file: Blob): Promise<string | null> {
    // Files are not persisted in local mode (localStorage is too small for photos).
    return null
  }

  async getFileUrl(): Promise<string | null> {
    return null
  }

  async removeFile(): Promise<void> {
    /* nothing stored */
  }

  /** Demo mode has a single local user who is always a member, so any code simply returns the org. */
  async joinWithCode(): Promise<string> {
    const [org] = this.db.organizations
    if (!org) throw new Error('Data demo belum tersedia.')
    return org.id
  }

  async createInvitation(orgId: string, role: 'admin' | 'staff', label: string | null, access?: InvitationAccess): Promise<CreatedInvitation> {
    const bytes = new Uint8Array(8)
    crypto.getRandomValues(bytes)
    const code = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
    await this.insert('invitations', {
      org_id: orgId,
      label: label?.trim() || null,
      email: null,
      role,
      input_only: role === 'staff' && access?.inputOnly === true,
      can_correct: role === 'staff' && access?.canCorrect === true,
      property_id: role === 'staff' ? this.kosOfOrg(orgId, access?.propertyId ?? null) : this.noKosFor(access?.propertyId ?? null),
      invited_by: null,
      expires_at: expiresAt,
      accepted_at: null,
      accepted_by: null,
    })
    return { code: formatCode(code), expiresAt }
  }

  async setMemberRole(orgId: string, userId: string, role: MemberRole): Promise<void> {
    const members = this.db.organization_members.filter((m) => m.org_id === orgId)
    const target = members.find((m) => m.user_id === userId)
    if (!target) throw new Error('Anggota tidak ditemukan.')
    if (target.role === 'owner' && role !== 'owner' && members.filter((m) => m.role === 'owner').length <= 1) {
      throw new Error('Tidak dapat mengubah peran pemilik terakhir.')
    }
    target.role = role
    // set_member_role: "Hanya input", "Boleh koreksi" and the one kos belong to staff only
    if (role !== 'staff' && target.input_only) target.input_only = false
    if (role !== 'staff' && target.can_correct) target.can_correct = false
    if (role !== 'staff' && target.property_id) target.property_id = null
    this.save()
  }

  /** Same checks as public.set_member_input_only; the caller's own role and id are the database's to check. */
  async setMemberInputOnly(orgId: string, userId: string, inputOnly: boolean): Promise<void> {
    const target = this.db.organization_members.find((m) => m.org_id === orgId && m.user_id === userId)
    if (!target) throw new Error('Anggota tidak ditemukan.')
    if (target.role !== 'staff') throw new Error('Hanya staf yang dapat dibatasi menjadi hanya input.')
    target.input_only = inputOnly
    this.save()
  }

  /** Same checks as public.set_member_can_correct; the caller's own role and id are the database's to check. */
  async setMemberCanCorrect(orgId: string, userId: string, value: boolean): Promise<void> {
    const target = this.db.organization_members.find((m) => m.org_id === orgId && m.user_id === userId)
    if (!target) throw new Error('Anggota tidak ditemukan.')
    if (target.role !== 'staff') throw new Error('Hanya staf yang perlu diberi izin koreksi.')
    target.can_correct = value
    this.save()
  }

  /** Same checks as public.set_member_property; the caller's own role and id are the database's to check. */
  async setMemberProperty(orgId: string, userId: string, propertyId: string | null): Promise<void> {
    const target = this.db.organization_members.find((m) => m.org_id === orgId && m.user_id === userId)
    if (!target) throw new Error('Anggota tidak ditemukan.')
    if (target.role !== 'staff') throw new Error(ONLY_STAFF_ONE_KOS_MESSAGE)
    target.property_id = this.kosOfOrg(orgId, propertyId)
    this.save()
  }

  /** null (all kos), or the id of a kos of this organisation */
  private kosOfOrg(orgId: string, propertyId: string | null): string | null {
    if (propertyId !== null && !this.db.properties.some((p) => p.id === propertyId && p.org_id === orgId)) throw new Error('Kos tidak ditemukan.')
    return propertyId
  }

  /** create_invitation_for_kos: a kos on a code that is not for staff is refused */
  private noKosFor(propertyId: string | null): null {
    if (propertyId !== null) throw new Error(ONLY_STAFF_ONE_KOS_MESSAGE)
    return null
  }

  async removeMember(orgId: string, userId: string): Promise<void> {
    this.db.organization_members = this.db.organization_members.filter(
      (m) => !(m.org_id === orgId && m.user_id === userId),
    )
    this.save()
  }

  /**
   * Same checks and messages as public.redate_lease (SPEC 7.6), then every write at once: everything is validated
   * before the first row changes, and a failed save restores the previous rows. Demo mode has one local owner, so the
   * owner/admin check is the caller's (useLeaseActions refuses staff before any read or write).
   */
  async redateLease(input: RedateLeaseInput, orgId?: string): Promise<void> {
    const lease = this.db.leases.find((l) => l.id === input.leaseId && (!orgId || l.org_id === orgId))
    if (!lease) throw new Error(REDATE_NOT_FOUND_MESSAGE)
    if (!isISODate(input.expectedStart) || !isISODate(input.newStart) || !isISODate(input.newEnd) || !Array.isArray(input.invoices)) {
      throw new Error(REDATE_INCOMPLETE_MESSAGE)
    }
    if (lease.status !== 'active') throw new Error(REDATE_INACTIVE_MESSAGE)
    if (lease.start_date !== input.expectedStart) throw new StaleWriteError()
    if (input.invoices.some((p) => !p?.id || !isISODate(p.period_start) || !isISODate(p.period_end) || !isISODate(p.due_date))) {
      throw new Error(REDATE_INCOMPLETE_MESSAGE)
    }
    // exactly the lease's invoices (void ones too), each once
    const own = this.db.invoices.filter((i) => i.lease_id === lease.id)
    const ids = new Set(input.invoices.map((i) => i.id))
    if (ids.size !== input.invoices.length || ids.size !== own.length || own.some((i) => !ids.has(i.id))) throw new StaleWriteError()
    if (input.newStart === lease.start_date) throw new Error(REDATE_SAME_DATE_MESSAGE)
    if (input.newEnd < input.newStart) throw new Error(REDATE_END_BEFORE_START_MESSAGE)
    if (input.invoices.some((p) => p.period_end < p.period_start)) throw new Error(REDATE_BAD_PERIOD_MESSAGE)
    // the planned check-out (SPEC 7.8) does not move with the start: the check constraint refuses a start on or after it
    if (lease.planned_checkout_date && lease.planned_checkout_date <= input.newStart) throw new Error(PLANNED_CHECKOUT_BEFORE_START_MESSAGE)
    // only collisions the correction creates: a lease that already overlaps the stored span (the previous tenant of a
    // room this lease moved into) is room history, as in public.redate_lease
    const history = (o: Row<'leases'>) => leaseOverlaps([o], lease.room_id, lease.start_date, lease.end_date, lease.id)
    if (leaseOverlaps(this.db.leases.filter((o) => !history(o)), lease.room_id, input.newStart, input.newEnd, lease.id)) {
      throw new Error(REDATE_OVERLAP_MESSAGE)
    }

    const now = new Date().toISOString()
    const byId = new Map(input.invoices.map((p) => [p.id, p]))
    const prevInvoices = this.db.invoices
    const prevLeases = this.db.leases
    this.db.invoices = prevInvoices.map((inv) => {
      const p = inv.lease_id === lease.id ? byId.get(inv.id) : undefined
      if (!p || (p.period_start === inv.period_start && p.period_end === inv.period_end && p.due_date === inv.due_date)) return inv
      return { ...inv, period_start: p.period_start, period_end: p.period_end, due_date: p.due_date, updated_at: now }
    })
    const note = input.note?.trim()
    this.db.leases = prevLeases.map((l) =>
      l.id === lease.id
        ? {
            ...l,
            start_date: input.newStart,
            end_date: input.newEnd,
            notes: note ? (l.notes?.trim() ? `${l.notes.trim()}\n${note}` : note) : l.notes,
            updated_at: now,
          }
        : l,
    )
    try {
      this.save()
    } catch (err) {
      this.db.invoices = prevInvoices
      this.db.leases = prevLeases
      throw err
    }
  }

  /**
   * Same checks, messages and result as public.cancel_mistaken_checkin: the active lease becomes cancelled, invoices
   * without any payment are voided, every payment stays. The permission check is the caller's, as for redateLease.
   */
  async cancelMistakenCheckin(leaseId: string, expectedStart: string, orgId?: string): Promise<CancelCheckinResult> {
    const lease = this.db.leases.find((l) => l.id === leaseId && (!orgId || l.org_id === orgId))
    if (!lease) throw new Error(REDATE_NOT_FOUND_MESSAGE)
    if (!isISODate(expectedStart)) throw new Error(CANCEL_CHECKIN_INCOMPLETE_MESSAGE)
    if (lease.status !== 'active') throw new Error(CANCEL_CHECKIN_NOT_ACTIVE_MESSAGE)
    if (lease.start_date !== expectedStart) throw new StaleWriteError(CANCEL_CHECKIN_STALE_MESSAGE)
    const prevLeases = this.db.leases
    const prevInvoices = this.db.invoices
    const now = new Date().toISOString()
    const own = new Set(prevInvoices.filter((i) => i.lease_id === lease.id).map((i) => i.id))
    const paid = new Set(this.db.payments.map((p) => p.invoice_id))
    const kept = this.db.payments.filter((p) => p.lease_id === lease.id || (p.invoice_id !== null && own.has(p.invoice_id)))
    let voided = 0
    this.db.invoices = prevInvoices.map((i) => {
      if (!own.has(i.id) || i.status === 'void' || paid.has(i.id)) return i
      voided++
      return { ...i, status: 'void', updated_at: now }
    })
    const today = this.today()
    const [year, month, day] = today.split('-').map(Number)
    const note = `${CANCEL_CHECKIN_NOTE} (${day} ${SHORT_MONTHS[month - 1]} ${year})`
    const yesterday = addDaysISO(today, -1)
    let end = lease.end_date < yesterday ? lease.end_date : yesterday
    if (end < lease.start_date) end = lease.start_date
    this.db.leases = prevLeases.map((l) =>
      l.id === lease.id ? { ...l, status: 'cancelled', end_date: end, notes: l.notes?.trim() ? `${l.notes.trim()}\n${note}` : note, updated_at: now } : l,
    )
    try {
      this.save()
    } catch (err) {
      this.db.leases = prevLeases
      this.db.invoices = prevInvoices
      throw err
    }
    // money received and not given back: a deposit deduction is the same money a second time
    const received = kept.reduce((sum, p) => (p.method === 'deposit' ? sum : sum + p.amount), 0)
    const refunded = this.db.expenses.reduce((sum, e) => (e.lease_id === lease.id && (e.category === 'deposit_refund' || e.category === 'rent_refund') ? sum + e.amount : sum), 0)
    return { payments_kept: kept.length, amount_kept: Math.max(0, received - refunded), invoices_voided: voided }
  }

  /**
   * Same checks, messages and result as public.revise_checkout: only the lease changes (checkout_date, end_date, a line
   * in the notes). Demo mode has one local owner, so the permission check is the caller's, as for redateLease.
   */
  async reviseCheckout(leaseId: string, expectedCheckout: string, newCheckout: string, orgId?: string): Promise<void> {
    const lease = this.db.leases.find((l) => l.id === leaseId && (!orgId || l.org_id === orgId))
    if (!lease) throw new Error(REDATE_NOT_FOUND_MESSAGE)
    if (!isISODate(expectedCheckout) || !isISODate(newCheckout)) throw new Error(REVISE_CHECKOUT_INCOMPLETE_MESSAGE)
    if (lease.status !== 'ended') throw new Error(REVISE_CHECKOUT_NOT_ENDED_MESSAGE)
    const old = lease.checkout_date
    if (old !== expectedCheckout) throw new StaleWriteError(REVISE_CHECKOUT_STALE_MESSAGE)
    if (newCheckout === old) throw new Error(REVISE_CHECKOUT_SAME_DATE_MESSAGE)
    if (newCheckout < lease.start_date) throw new Error(REVISE_CHECKOUT_BEFORE_START_MESSAGE)
    if (newCheckout > this.today() && newCheckout > old) throw new Error(REVISE_CHECKOUT_FUTURE_MESSAGE)
    const lastNight = addDaysISO(newCheckout, -1)
    if (newCheckout > old && this.addedNightsTaken(lease, old, newCheckout)) throw new Error(LEASE_OVERLAP_MESSAGE)

    // the last billed night of the rent invoices that still stand
    let covered = ''
    for (const i of this.db.invoices) {
      if (i.lease_id === lease.id && i.status !== 'void' && (i.invoice_type ?? 'rent') === 'rent' && i.period_end > covered) covered = i.period_end
    }
    let end = lease.end_date > covered ? lease.end_date : covered
    if (end > lastNight) end = lastNight
    if (end < lease.start_date) end = lease.start_date

    const note = `Tanggal check-out dikoreksi dari ${formatDate(old)} ke ${formatDate(newCheckout)} (${formatDate(this.today())})`
    const prevLeases = this.db.leases
    this.db.leases = prevLeases.map((l) =>
      l.id === lease.id
        ? {
            ...l,
            checkout_date: newCheckout,
            end_date: end,
            notes: l.notes?.trim() ? `${l.notes.trim()}\n${note}` : note,
            updated_at: new Date().toISOString(),
          }
        : l,
    )
    try {
      this.save()
    } catch (err) {
      this.db.leases = prevLeases
      throw err
    }
  }
}

/** Column defaults of public.waitlist for rows inserted without them. */
function withWaitlistDefaults(row: Record<string, unknown>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {
    property_id: null,
    phone: null,
    wanted_from: null,
    period_type: 'daily',
    quantity: 1,
    max_price: null,
    room_note: null,
    notes: null,
    status: 'waiting',
    lease_id: null,
    created_by: null,
    nik: null,
    tenant_prefill: null,
  }
  const next = { ...row }
  for (const [k, v] of Object.entries(defaults)) if (next[k] === undefined) next[k] = v
  return next
}

/** The CHECK constraint leases_planned_checkout_check (SPEC 7.8): a planned check-out is after the start date. */
function assertLeaseRow(row: Lease): void {
  const planned = row.planned_checkout_date
  if (planned !== null && planned !== undefined && !(isISODate(planned) && planned > row.start_date)) throw new Error(PLANNED_CHECKOUT_BEFORE_START_MESSAGE)
}

/** invoices_invoice_type_check and invoices_charge_shape_check (SPEC 7.31): a charge is an amount above 0 on one day. */
function assertInvoiceRow(row: Record<string, unknown>): void {
  const type = row.invoice_type ?? 'rent'
  if (type !== 'rent' && type !== 'charge') throw new Error(CHARGE_SHAPE_MESSAGE)
  if (type !== 'charge') return
  const n = (k: string) => Number(row[k] ?? 0)
  const ok =
    n('base_amount') === 0 &&
    n('addons_amount') === 0 &&
    Number(row.quantity ?? 1) === 1 &&
    (row.period_type ?? null) === null &&
    row.period_end === row.period_start &&
    n('extra_amount') > 0 &&
    n('total_amount') > 0
  if (!ok) throw new Error(CHARGE_SHAPE_MESSAGE)
}

/** waitlist_tenant_prefill_check: a JSON object whose stored text is at most 4000 bytes. */
function isWaitlistPrefill(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  // jsonb writes a space after every colon and comma: two more bytes per key than JSON.stringify
  return new TextEncoder().encode(JSON.stringify(value)).length + 2 * Object.keys(value).length <= 4000
}

/** The CHECK constraints of public.waitlist. */
function assertWaitlistRow(row: WaitlistEntry): void {
  if (typeof row.name !== 'string' || !row.name.trim()) throw new Error('Nama wajib diisi.')
  if (!(PERIOD_TYPES as readonly string[]).includes(row.period_type)) throw new Error('Jenis sewa tidak valid.')
  if (!Number.isInteger(row.quantity) || row.quantity < 1) throw new Error('Jumlah minimal 1.')
  if (row.max_price !== null && (!Number.isFinite(row.max_price) || row.max_price < 0)) throw new Error('Harga maksimal tidak boleh negatif.')
  if (!(WAITLIST_STATUSES as readonly string[]).includes(row.status)) throw new Error('Status daftar tunggu tidak valid.')
  if (row.wanted_from !== null && !isISODate(row.wanted_from)) throw new Error('Tanggal mulai tidak valid.')
  // waitlist_nik_check and waitlist_tenant_prefill_check
  if (row.nik != null && !(typeof row.nik === 'string' && /^\d{16}$/.test(row.nik))) throw new Error('NIK harus 16 angka.')
  if (row.tenant_prefill != null && !isWaitlistPrefill(row.tenant_prefill)) throw new Error('Data hasil scan tidak valid atau terlalu besar.')
}

/** The CHECK constraints of the Kredit Claude settings (SPEC 7.17) and the Scan KTP reader (SPEC 7.19) on public.organizations. */
function assertOrganizationRow(row: Record<string, unknown>): void {
  const engine = row.ktp_scan_engine
  if (engine !== undefined && engine !== null && !(KTP_SCAN_ENGINES as readonly unknown[]).includes(engine)) {
    throw new Error('Pembaca Scan KTP tidak dikenal.')
  }
  const credit = row.claude_credit_monthly_usd
  if (credit !== undefined && credit !== null && !(typeof credit === 'number' && Number.isFinite(credit) && credit >= 0)) {
    throw new Error('Kredit per bulan tidak boleh negatif.')
  }
  const day = row.claude_credit_renewal_day
  if (day !== undefined && day !== null && !(Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 31)) {
    throw new Error('Tanggal pembaruan harus 1–31.')
  }
}

/** The CHECK constraints of public.history_income that an update can break (SPEC 7.34.1). */
function assertHistoryIncomeRow(row: Record<string, unknown>): void {
  if (!(HISTORY_INCOME_STATUSES as readonly unknown[]).includes(row.status)) throw new Error('Status data historis tidak valid.')
  if (row.status !== 'counted' && (typeof row.remark !== 'string' || !row.remark.trim())) throw new Error(HISTORY_REMARK_REQUIRED_MESSAGE)
}

/** The CHECK constraints of public.intake_messages (SPEC 7.36). */
function assertIntakeMessageRow(row: Record<string, unknown>): void {
  if (row.role !== 'user' && row.role !== 'assistant') throw new Error('Pesan tidak valid.')
  const length = typeof row.content === 'string' ? [...row.content].length : 0
  if (length < 1 || length > 4000) throw new Error('Pesan harus 1–4000 karakter.')
}

/** The CHECK constraints of public.scan_usage (SPEC 7.17). */
function assertScanUsageRow(row: Record<string, unknown>): void {
  const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 0
  if (typeof row.model !== 'string' || !row.model.trim()) throw new Error('Model tidak valid.')
  if (!count(row.input_tokens) || !count(row.output_tokens)) throw new Error('Jumlah token tidak valid.')
  if (!(Number(row.cost_usd) >= 0)) throw new Error('Biaya tidak valid.')
  if (!(SCAN_OUTCOMES as readonly unknown[]).includes(row.outcome)) throw new Error('Hasil scan tidak valid.')
  const read = row.outcome === 'ok'
  if (read !== (row.kind !== null && row.kind !== undefined) || read !== (row.lines !== null && row.lines !== undefined)) throw new Error('Hasil scan tidak valid.')
  if (read && !count(row.lines)) throw new Error('Jumlah baris tidak valid.')
}

function isISODate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

const TABLES_WITH_UPDATED_AT: ReadonlySet<TableName> = new Set<TableName>([
  'properties',
  'rooms',
  'tenants',
  'leases',
  'invoices',
  'expenses',
  'waitlist',
  'history_income',
])

function hasUpdatedAt(table: TableName): boolean {
  return TABLES_WITH_UPDATED_AT.has(table)
}

/** Whether the table has an updated_at column (the offline queue records it as the base of an update). */
export const tableHasUpdatedAt = hasUpdatedAt

export type { Db as LocalDb }
export { emptyDb as emptyLocalDb }

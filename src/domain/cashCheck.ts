/**
 * "Cek uang": what each member recorded on one day, so the owner can count the cash handed over, match transfers
 * against the bank statement and see what staff corrected. Pure: no React, no I/O.
 * SPEC 7.38 adds: money recorded that day for another day, and money still recorded on a cancelled stay.
 *
 * - Money received = every payment with method cash / transfer / qris, whatever its kind (rent, deposit, other).
 *   Method 'deposit' (potong jaminan) and 'other' are listed apart and never added to cash.
 * - Money out = every expense dated that day, refunds included. Expenses do not store how they were paid, so
 *   `cashToHandOver` assumes all of them were paid in cash.
 */
import type { AuditLogEntry, Expense, OrganizationMember, Payment } from '../types/db'
import { REFUND_CATEGORIES } from '../types/db'
import { matchesProperty } from './finance'

export const UNKNOWN_AUTHOR_LABEL = 'Tidak diketahui'
export const UNNAMED_MEMBER_LABEL = 'Anggota tanpa e-mail'

type Member = Pick<OrganizationMember, 'user_id' | 'email' | 'role'>

/** The calendar day in WIB (UTC+7, no daylight saving) of a stored timestamp; '' when it cannot be read. */
export function wibDay(timestamp: string): string {
  const ms = Date.parse(timestamp)
  return Number.isNaN(ms) ? '' : new Date(ms + 7 * 3600_000).toISOString().slice(0, 10)
}

/** Recorded on a later calendar day than the day the money is said to have been paid. */
export function recordedLate(payment: Pick<Payment, 'paid_at' | 'created_at'>): boolean {
  return wibDay(payment.created_at) > payment.paid_at.slice(0, 10)
}

/** The same for money out. */
export function expenseRecordedLate(expense: Pick<Expense, 'expense_date' | 'created_at'>): boolean {
  return wibDay(expense.created_at) > expense.expense_date.slice(0, 10)
}

export interface CashLine {
  payment: Payment
  late: boolean
}

export interface CashGroup {
  total: number
  /** oldest record first */
  lines: CashLine[]
}

export interface MemberSection {
  /** null = no author, or an author who is not in the member list */
  userId: string | null
  label: string
  cash: CashGroup
  transfer: CashGroup
  qris: CashGroup
  /** method 'deposit': potong jaminan, no money changed hands */
  depositUsed: CashGroup
  /** method 'other' */
  other: CashGroup
  /** refunds to tenants first, then the rest, oldest record first */
  expenses: Expense[]
  expenseTotal: number
  /** cash.total - expenseTotal; negative when more went out than came in */
  cashToHandOver: number
}

export interface DayCashCheck {
  /** members in the order of the member list, the unknown author last; only those with a record that day */
  sections: MemberSection[]
  totals: { cash: number; transfer: number; qris: number }
  /** with a kos filter: expenses of the day without a kos, left out of every section; 0 without a filter */
  sharedExpensesExcluded: number
}

export interface DayCashInput {
  /** 'YYYY-MM-DD' */
  day: string
  payments: readonly Payment[]
  expenses: readonly Expense[]
  members: readonly Member[]
  /** undefined = every kos (shared expenses included), else only these (see matchesProperty) */
  propertyIds?: string[]
}

const byRecorded = (a: { created_at: string; id: string }, b: { created_at: string; id: string }) =>
  a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)

const emptyGroup = (): CashGroup => ({ total: 0, lines: [] })

function groupOf(section: MemberSection, method: Payment['method']): CashGroup {
  switch (method) {
    case 'cash':
      return section.cash
    case 'transfer':
      return section.transfer
    case 'qris':
      return section.qris
    case 'deposit':
      return section.depositUsed
    default:
      return section.other
  }
}

export function dayCashCheck({ day, payments, expenses, members, propertyIds }: DayCashInput): DayCashCheck {
  const known = new Map(members.map((m) => [m.user_id, m]))
  const byAuthor = new Map<string | null, MemberSection>()
  const sectionFor = (createdBy: string | null | undefined): MemberSection => {
    const member = createdBy ? known.get(createdBy) : undefined
    const userId = member?.user_id ?? null
    let section = byAuthor.get(userId)
    if (!section) {
      section = {
        userId,
        label: member ? member.email || UNNAMED_MEMBER_LABEL : UNKNOWN_AUTHOR_LABEL,
        cash: emptyGroup(),
        transfer: emptyGroup(),
        qris: emptyGroup(),
        depositUsed: emptyGroup(),
        other: emptyGroup(),
        expenses: [],
        expenseTotal: 0,
        cashToHandOver: 0,
      }
      byAuthor.set(userId, section)
    }
    return section
  }

  const dayPayments = payments.filter((p) => p.paid_at.slice(0, 10) === day && matchesProperty(p.property_id, propertyIds)).sort(byRecorded)
  for (const payment of dayPayments) {
    const group = groupOf(sectionFor(payment.created_by), payment.method)
    group.total += payment.amount
    group.lines.push({ payment, late: recordedLate(payment) })
  }

  let sharedExpensesExcluded = 0
  const dayExpenses = expenses.filter((e) => e.expense_date.slice(0, 10) === day)
  const refundLast = (e: Expense) => (REFUND_CATEGORIES.includes(e.category) ? 0 : 1)
  for (const expense of [...dayExpenses].sort((a, b) => refundLast(a) - refundLast(b) || byRecorded(a, b))) {
    if (!matchesProperty(expense.property_id, propertyIds)) {
      if (expense.property_id === null) sharedExpensesExcluded += expense.amount
      continue
    }
    const section = sectionFor(expense.created_by)
    section.expenses.push(expense)
    section.expenseTotal += expense.amount
  }

  const order = new Map(members.map((m, i) => [m.user_id, i]))
  const rank = (s: MemberSection) => (s.userId === null ? members.length : (order.get(s.userId) ?? members.length))
  const sections = [...byAuthor.values()].sort((a, b) => rank(a) - rank(b))
  const totals = { cash: 0, transfer: 0, qris: 0 }
  for (const s of sections) {
    s.cashToHandOver = s.cash.total - s.expenseTotal
    totals.cash += s.cash.total
    totals.transfer += s.transfer.total
    totals.qris += s.qris.total
  }
  return { sections, totals, sharedExpensesExcluded }
}

// ---------- recorded for another day (SPEC 7.38) ----------

/**
 * Payments typed in on `day` (WIB) that are dated another day: they are in that other day's figures, so the money handed
 * over today can be larger than "Total hari ini" says. Oldest record first.
 */
export function recordedForOtherDays(payments: readonly Payment[], day: string, propertyIds?: string[]): Payment[] {
  return payments
    .filter((p) => wibDay(p.created_at) === day && p.paid_at.slice(0, 10) !== day && matchesProperty(p.property_id, propertyIds))
    .sort(byRecorded)
}

/** Money out typed in on `day` (WIB) but dated another day: an old day's "harus disetor" became smaller today. */
export function expensesForOtherDays(expenses: readonly Expense[], day: string, propertyIds?: string[]): Expense[] {
  return expenses
    .filter((e) => wibDay(e.created_at) === day && e.expense_date.slice(0, 10) !== day && matchesProperty(e.property_id, propertyIds))
    .sort(byRecorded)
}

/**
 * The money a stay still has on record: what was received for it (not a settlement out of the deposit, which moves no
 * money) less what was recorded as refunded. Shown next to a cancelled stay, so the owner looks at it.
 */
export function moneyStillRecorded(leaseId: string, payments: readonly Payment[], expenses: readonly Expense[]): number {
  const received = payments.filter((p) => p.lease_id === leaseId && p.method !== 'deposit').reduce((sum, p) => sum + p.amount, 0)
  const returned = expenses.filter((e) => e.lease_id === leaseId && REFUND_CATEGORIES.includes(e.category)).reduce((sum, e) => sum + e.amount, 0)
  return Math.max(0, received - returned)
}

// ---------- corrections by staff ----------

export const CORRECTION_TABLES = ['leases', 'invoices', 'payments', 'expenses', 'lease_addons'] as const

/**
 * The columns whose change counts as a correction: money, dates, and what moves money elsewhere (method, kind, room,
 * tenant). An invoice status written by the database after a payment is not one; voiding is (see below).
 */
const CORRECTION_COLUMNS: Record<string, readonly string[]> = {
  leases: ['price_per_period', 'deposit_amount', 'start_date', 'end_date', 'checkout_date', 'planned_checkout_date', 'period_type', 'status', 'room_id', 'tenant_id'],
  invoices: ['total_amount', 'base_amount', 'addons_amount', 'extra_amount', 'discount_amount', 'period_start', 'period_end', 'due_date'],
  payments: ['amount', 'paid_at', 'method', 'kind', 'lease_id'],
  expenses: ['amount', 'expense_date', 'category', 'property_id', 'lease_id', 'description'],
  // the price of an add-on goes into every later bill of its stay
  lease_addons: ['amount', 'billing', 'name'],
}

type Data = Record<string, unknown>

const differs = (a: unknown, b: unknown) => String(a ?? '') !== String(b ?? '')

function inProperties(entry: AuditLogEntry, propertyIds: string[] | undefined): boolean {
  // an add-on names only its stay, not the kos: shown under every filter rather than under none
  if (propertyIds === undefined || entry.table_name === 'lease_addons') return true
  return [entry.old_data, entry.new_data].some((d) => typeof d?.property_id === 'string' && matchesProperty(d.property_id, propertyIds))
}

/** An update reduced to its correction columns (every other column reads as unchanged); null when none of them changed. */
function correctionOnly(entry: AuditLogEntry): AuditLogEntry | null {
  const before: Data | null = entry.old_data
  const after: Data | null = entry.new_data
  if (!before || !after) return null
  const columns = (CORRECTION_COLUMNS[entry.table_name] ?? []).filter((c) => differs(before[c], after[c]))
  if (entry.table_name === 'invoices' && differs(before.status, after.status) && (before.status === 'void' || after.status === 'void')) {
    columns.push('status')
  }
  if (columns.length === 0) return null
  return { ...entry, new_data: { ...before, ...Object.fromEntries(columns.map((c) => [c, after[c]])) } }
}

/**
 * Updates and deletes of leases (a cancellation is one) and their add-ons, invoices, payments and expenses made on `day` (WIB) by someone who is not an owner or admin
 * (a member since removed counts; a change without a signed-in user does not), newest first.
 */
export function staffCorrections(entries: readonly AuditLogEntry[], members: readonly Member[], day: string, propertyIds?: string[]): AuditLogEntry[] {
  const bosses = new Set(members.filter((m) => m.role === 'owner' || m.role === 'admin').map((m) => m.user_id))
  const result: AuditLogEntry[] = []
  for (const entry of entries) {
    if (!(CORRECTION_TABLES as readonly string[]).includes(entry.table_name)) continue
    if (entry.action !== 'update' && entry.action !== 'delete') continue
    if (!entry.changed_by || bosses.has(entry.changed_by)) continue
    if (wibDay(entry.changed_at) !== day || !inProperties(entry, propertyIds)) continue
    const shown = entry.action === 'delete' ? entry : correctionOnly(entry)
    if (shown) result.push(shown)
  }
  return result.sort((a, b) => b.changed_at.localeCompare(a.changed_at))
}

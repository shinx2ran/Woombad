/**
 * SPEC 7.38: what the first screen of a "Hanya input" member says about a check-in that did not finish, because her
 * phone closed the app behind her back: a form typed but not saved, or a save cut off half-way (the stay may be written
 * and the money not). Read from the phone's own notes (lib/formDraft) and checked against the data.
 */
import { outstandingFor } from '../../domain/billing'
import type { Expense, ExpenseCategory, Invoice, Lease, Payment, PaymentMethod, Room, Tenant, WaitlistEntry } from '../../types/db'

export const checkInDraftKey = (orgId: string, roomId: string) => `checkin.${orgId}.${roomId}`
export const checkInDraftPrefix = (orgId: string) => `checkin.${orgId}.`
export const checkInSavingKey = (orgId: string, roomId: string) => `saving.${orgId}.${roomId}`
export const checkInSavingPrefix = (orgId: string) => `saving.${orgId}.`
/** a check-in from Daftar tunggu is kept under its entry, a payment under its stay (the camera closes the app) */
export const waitlistDraftKey = (orgId: string, entryId: string) => `tunggu.${orgId}.${entryId}`
export const waitlistDraftPrefix = (orgId: string) => `tunggu.${orgId}.`
export const paymentDraftKey = (orgId: string, leaseId: string) => `bayar.${orgId}.${leaseId}`
export const paymentDraftPrefix = (orgId: string) => `bayar.${orgId}.`

/** the sheets of a stay but "Terima pembayaran" leave a note while open: nothing is kept of what was typed in them */
export const sheetNoteKey = (orgId: string, leaseId: string) => `lembar.${orgId}.${leaseId}`
export const sheetNotePrefix = (orgId: string) => `lembar.${orgId}.`
/** a new daftar tunggu entry not saved yet (SimpleWaitlistForm) */
export const newEntryDraftKey = (orgId: string) => `waitlist.${orgId}`

/** an expense typed by hand and not saved yet (ExpenseFormModal): the receipt camera can close the app */
export const expenseDraftKey = (orgId: string) => `pengeluaran.${orgId}`

export interface ExpenseKept {
  expenseDate: string
  property: string
  category: ExpenseCategory
  leaseId: string
  amount: number
  description: string
  vendor: string
  split: boolean
  /** the expenses there were when it was typed, null while they were not read */
  before: string[] | null
}

/** saved after all (the app closed during the save): one like it came since; split over the kos the amounts differ */
export const expenseDraftSaved = (draft: ExpenseKept, expenses: readonly Expense[]) =>
  draft.before !== null &&
  expenses.some(
    (e) =>
      !draft.before!.includes(e.id) &&
      e.category === draft.category &&
      e.expense_date === draft.expenseDate &&
      e.description === draft.description.trim() &&
      (draft.split || e.amount === draft.amount),
  )

export interface SheetNote {
  /** Bayar & perpanjang, Tambah biaya, Terima uang jaminan, Check-out, Ubah check-in */
  kind: 'perpanjang' | 'biaya' | 'jaminan' | 'checkout' | 'koreksi'
  /** the stay's bills and payments when the sheet opened: what came since tells how far the save got */
  bills: string[]
  payments: string[]
}

/** "Ubah check-in" writes this just before it saves and removes it once everything is saved (or nothing was) */
export const correctionNoteKey = (orgId: string, leaseId: string) => `koreksi.${orgId}.${leaseId}`
export const correctionNotePrefix = (orgId: string) => `koreksi.${orgId}.`

export interface CorrectionNote {
  /** the line its last step writes in the stay's notes, and how often it stood there before: once more = all saved */
  line: string
  before: number
  /** what the stay should say afterwards */
  wanted: { label: string; to: string }[]
}

export const lineCount = (notes: string | null, line: string) => (notes ?? '').split('\n').filter((l) => l === line).length

/** What is kept of a payment not saved yet: no photo, no tick. */
export interface PaymentDraft {
  invoiceId: string
  amount: number
  method: PaymentMethod
  paidAt: string
  notes: string
  /** the stay's payments when the sheet opened: one that came since may well be this money, so the draft is dropped */
  before: string[]
}

export const paymentDraftStale = (draft: PaymentDraft, payments: readonly Payment[], leaseId: string) => payments.some((p) => p.lease_id === leaseId && !draft.before.includes(p.id))

/** a cut-off save is money: remembered longer than a half-typed form */
export const SAVING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** Written just before a check-in is saved, removed once everything is written. */
export interface SavingCheckIn {
  tenantName: string
  startDate: string
  /** the money this save records as received: rent and deposit */
  expected: number
  /** the room's stays before this save: none of them is the one it wrote (a second guest on the same day) */
  before: string[]
}

export type CheckInNotice =
  /** the stay is saved but not all of the money she took: `hasBill` = a payment can be recorded on it */
  | { kind: 'unpaid'; roomId: string; roomName: string; tenantName: string; leaseId: string; missing: number; hasBill: boolean }
  /** nothing of the stay was saved */
  | { kind: 'interrupted'; roomId: string; roomName: string; tenantName: string; roomFree: boolean; entryId?: string }
  /** a payment typed and left: it comes back with the stay */
  | { kind: 'payment'; roomId: string; roomName: string; tenantName: string; leaseId: string }
  /** a sheet of a stay neither saved nor closed; `billed` = its bill is stored, the money is not */
  | { kind: 'sheet'; sheet: SheetNote['kind']; billed: boolean; roomId: string; roomName: string; tenantName: string; leaseId: string }
  /** a correction of a stay cut off while it was saved: some of it may be stored */
  | { kind: 'correction'; wanted: CorrectionNote['wanted']; roomId: string; roomName: string; tenantName: string; leaseId: string }
  /** a new daftar tunggu entry typed and left */
  | { kind: 'newEntry'; roomId: ''; roomName: ''; tenantName: string }
  /** a check-in from Daftar tunggu typed and left: it comes back with the entry */
  | { kind: 'waitlist'; roomId: string; roomName: string; tenantName: string; entryId: string }
  /** a form typed and left: it comes back with the room */
  | { kind: 'draft'; roomId: string; roomName: string }
  /** an expense typed and left: money paid out that is recorded nowhere */
  | { kind: 'expense'; roomId: ''; roomName: ''; amount: number; description: string }

export interface NoticeInput {
  rooms: readonly Room[]
  leases: readonly Lease[]
  invoices: readonly Invoice[]
  payments: readonly Payment[]
  /** a room someone lives in, or under repair: no check-in can go there */
  taken: (room: Room) => boolean
  saving: readonly { id: string; values: SavingCheckIn }[]
  drafts: readonly { id: string }[]
  paymentDrafts?: readonly { id: string; values: PaymentDraft }[]
  waitlistDrafts?: readonly { id: string; values: { roomId?: string } }[]
  entries?: readonly WaitlistEntry[]
  tenants?: readonly Tenant[]
  sheets?: readonly { id: string; values: SheetNote }[]
  corrections?: readonly { id: string; values: CorrectionNote }[]
  newEntry?: { name: string } | null
  expense?: { amount: number; description: string } | null
}

/**
 * The notices, most urgent first, the rooms whose cut-off save turned out to be complete, and the stays whose sheet note
 * or correction note has no use any more (those notes go).
 */
export function checkInNotices(input: NoticeInput): { notices: CheckInNotice[]; complete: string[]; sheetsDone: string[]; correctionsDone: string[] } {
  const unpaid: CheckInNotice[] = []
  const interrupted: CheckInNotice[] = []
  const complete: string[] = []
  const roomById = new Map(input.rooms.map((r) => [r.id, r]))
  const noted = new Set<string>()
  // the daftar tunggu check-ins still open: a waiting entry and the room picked for it
  const waiting = (input.waitlistDrafts ?? []).flatMap(({ id, values }) => {
    const entry = input.entries?.find((e) => e.id === id && e.status === 'waiting')
    const room = values.roomId ? roomById.get(values.roomId) : undefined
    return entry && room ? [{ entry, room }] : []
  })
  for (const { id: roomId, values } of input.saving) {
    const room = roomById.get(roomId)
    if (!room) continue
    noted.add(roomId)
    const lease = input.leases.find((l) => l.room_id === roomId && l.status !== 'cancelled' && l.start_date === values.startDate && !values.before.includes(l.id))
    if (!lease) {
      const entryId = waiting.find((w) => w.room.id === roomId)?.entry.id
      interrupted.push({ kind: 'interrupted', roomId, roomName: room.name, tenantName: values.tenantName, roomFree: !input.taken(room), ...(entryId ? { entryId } : {}) })
      continue
    }
    const hasBill = input.invoices.some((i) => i.lease_id === lease.id && i.status !== 'void')
    const paid = input.payments.filter((p) => p.lease_id === lease.id && p.method !== 'deposit').reduce((sum, p) => sum + p.amount, 0)
    if (paid >= values.expected && hasBill) complete.push(roomId)
    else unpaid.push({ kind: 'unpaid', roomId, roomName: room.name, tenantName: values.tenantName, leaseId: lease.id, missing: Math.max(0, values.expected - paid), hasBill })
  }
  const drafts: CheckInNotice[] = input.drafts.flatMap(({ id }) => {
    const room = roomById.get(id)
    return room && !noted.has(id) && !input.taken(room) ? [{ kind: 'draft' as const, roomId: id, roomName: room.name }] : []
  })
  const payments: CheckInNotice[] = (input.paymentDrafts ?? []).flatMap(({ id, values }) => {
    const lease = input.leases.find((l) => l.id === id && l.status !== 'cancelled')
    const room = lease ? roomById.get(lease.room_id) : undefined
    if (!lease || !room || paymentDraftStale(values, input.payments, id)) return []
    // nothing owed: the stay offers no "Terima pembayaran", so there is nothing to continue
    if (!input.invoices.some((i) => i.lease_id === id && outstandingFor(i, input.payments as Payment[]) > 0)) return []
    return [{ kind: 'payment' as const, roomId: room.id, roomName: room.name, tenantName: input.tenants?.find((t) => t.id === lease.tenant_id)?.full_name ?? '', leaseId: id }]
  })
  const fromList: CheckInNotice[] = waiting.flatMap(({ entry, room }) =>
    !noted.has(room.id) && !input.taken(room) ? [{ kind: 'waitlist' as const, roomId: room.id, roomName: room.name, tenantName: entry.name, entryId: entry.id }] : [],
  )
  const half: CheckInNotice[] = []
  const unsaved: CheckInNotice[] = []
  const sheetsDone: string[] = []
  for (const { id: leaseId, values } of input.sheets ?? []) {
    // a charge and a correction are also made on a stay that is over; the rest only while it runs, and a check-out or a
    // deposit asked of an ended stay has arrived or is not asked any more
    const afterwards = values.kind === 'biaya' || values.kind === 'koreksi'
    const lease = input.leases.find((l) => l.id === leaseId && (l.status === 'active' || (afterwards && l.status === 'ended')))
    const room = lease ? roomById.get(lease.room_id) : undefined
    // money recorded since says a money sheet was saved. Not a check-out: its deductions are stored before the stay ends
    const moneyCame = values.kind !== 'checkout' && values.kind !== 'koreksi' && input.payments.some((p) => p.lease_id === leaseId && !values.payments.includes(p.id))
    // a correction being saved has its own, more exact note
    const savingCorrection = values.kind === 'koreksi' && (input.corrections ?? []).some((c) => c.id === leaseId)
    if (!lease || !room || moneyCame || savingCorrection) {
      sheetsDone.push(leaseId)
      continue
    }
    const billed =
      (values.kind === 'perpanjang' || values.kind === 'biaya') &&
      input.invoices.some((i) => i.lease_id === leaseId && !values.bills.includes(i.id) && outstandingFor(i, input.payments as Payment[]) > 0)
    const tenantName = input.tenants?.find((t) => t.id === lease.tenant_id)?.full_name ?? ''
    ;(billed ? half : unsaved).push({ kind: 'sheet', sheet: values.kind, billed, roomId: room.id, roomName: room.name, tenantName, leaseId })
  }
  const corrected: CheckInNotice[] = []
  const correctionsDone: string[] = []
  for (const { id: leaseId, values } of input.corrections ?? []) {
    const lease = input.leases.find((l) => l.id === leaseId && l.status !== 'cancelled')
    const room = lease ? roomById.get(lease.room_id) : undefined
    if (!lease || !room || lineCount(lease.notes, values.line) > values.before) correctionsDone.push(leaseId)
    else corrected.push({ kind: 'correction', wanted: values.wanted, roomId: room.id, roomName: room.name, tenantName: input.tenants?.find((t) => t.id === lease.tenant_id)?.full_name ?? '', leaseId })
  }
  const newEntry: CheckInNotice[] = input.newEntry ? [{ kind: 'newEntry', roomId: '', roomName: '', tenantName: input.newEntry.name }] : []
  const expense: CheckInNotice[] = input.expense ? [{ kind: 'expense', roomId: '', roomName: '', amount: input.expense.amount, description: input.expense.description.trim() }] : []
  return { notices: [...unpaid, ...interrupted, ...half, ...corrected, ...payments, ...unsaved, ...expense, ...fromList, ...drafts, ...newEntry], complete, sheetsDone, correctionsDone }
}

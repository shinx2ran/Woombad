/**
 * SPEC 7.38: what the first screen of a "Hanya input" member says about a check-in that did not finish, because her
 * phone closed the app behind her back: a form typed but not saved, or a save cut off half-way (the stay may be written
 * and the money not). Read from the phone's own notes (lib/formDraft) and checked against the data.
 */
import type { Invoice, Lease, Payment, PaymentMethod, Room, Tenant, WaitlistEntry } from '../../types/db'

export const checkInDraftKey = (orgId: string, roomId: string) => `checkin.${orgId}.${roomId}`
export const checkInDraftPrefix = (orgId: string) => `checkin.${orgId}.`
export const checkInSavingKey = (orgId: string, roomId: string) => `saving.${orgId}.${roomId}`
export const checkInSavingPrefix = (orgId: string) => `saving.${orgId}.`
/** a check-in from Daftar tunggu is kept under its entry, a payment under its stay (the camera closes the app) */
export const waitlistDraftKey = (orgId: string, entryId: string) => `tunggu.${orgId}.${entryId}`
export const waitlistDraftPrefix = (orgId: string) => `tunggu.${orgId}.`
export const paymentDraftKey = (orgId: string, leaseId: string) => `bayar.${orgId}.${leaseId}`
export const paymentDraftPrefix = (orgId: string) => `bayar.${orgId}.`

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
  /** a check-in from Daftar tunggu typed and left: it comes back with the entry */
  | { kind: 'waitlist'; roomId: string; roomName: string; tenantName: string; entryId: string }
  /** a form typed and left: it comes back with the room */
  | { kind: 'draft'; roomId: string; roomName: string }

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
}

/** The notices, most urgent first, and the rooms whose cut-off save turned out to be complete (their note goes). */
export function checkInNotices(input: NoticeInput): { notices: CheckInNotice[]; complete: string[] } {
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
    return [{ kind: 'payment' as const, roomId: room.id, roomName: room.name, tenantName: input.tenants?.find((t) => t.id === lease.tenant_id)?.full_name ?? '', leaseId: id }]
  })
  const fromList: CheckInNotice[] = waiting.flatMap(({ entry, room }) =>
    !noted.has(room.id) && !input.taken(room) ? [{ kind: 'waitlist' as const, roomId: room.id, roomName: room.name, tenantName: entry.name, entryId: entry.id }] : [],
  )
  return { notices: [...unpaid, ...interrupted, ...payments, ...fromList, ...drafts], complete }
}

/**
 * The outbox (SPEC 7.35, phase 2): the writes made without a connection, kept in order on the device until the sender
 * (sync.ts) has delivered them. It lives in the mirror's KvStore under one key, and every change runs as ONE step of
 * the mirror's serial queue (Mirror.exclusive), so a clear (sign-out, another user) also empties it and a queued entry
 * and its local row never exist apart.
 *
 * API for the screens (all of it is safe to call at any time; none of it throws for an empty queue):
 *   getOutbox()                         the device's outbox (one per page)
 *   outbox.subscribe(cb) / getSnapshot()  for React `useSyncExternalStore`; the snapshot is `{ entries, pending, held,
 *                                        total }`, replaced (new object) only when something changed
 *   outbox.load()                       read the queue from the device once (call it when the app starts)
 *   outbox.retry(id)                    a held entry goes back to pending; the sender then tries it again
 *   outbox.previewDiscard(id)           dry run: the entries a discard would remove (the entry itself and everything
 *                                        that depends on it), for the confirm dialog
 *   outbox.discard(id)                  removes them, and removes the rows they created from the device copy;
 *                                        returns what was removed
 *   describeEntry(entry)                short Indonesian label, e.g. "Pembayaran Rp 500.000" (screen text)
 *   OfflineRefusedError, OFFLINE_REFUSED_MESSAGE, OUTBOX_BUSY_MESSAGE
 *                                       thrown by OfflineRepo for an action that cannot be queued (see below)
 *
 * Everything else here (mutate, complete, hold, renumber, overlay helpers) is internal to the offline engine.
 */
import type { Invoice, Payment, Row, TableName } from '../../types/db'
import { deriveInvoiceStatus, paidAmountFor } from '../../domain/billing'
import { formatRupiah } from '../format'
import { applyListOptions } from '../repo/listOptions'
import type { ListOptions } from '../repo/types'
import { getMirror, type Mirror, type MirrorStep } from './mirror'

export const OUTBOX_KEY = 'outbox:v1'

/** The two refusals of an action that would have to be queued but may not be. Neither matches isFetchFailure. */
export const OFFLINE_REFUSED_MESSAGE = 'Tindakan ini butuh koneksi internet.'
export const OUTBOX_BUSY_MESSAGE = 'Selesaikan dulu catatan yang belum terkirim (menu Belum terkirim).'

/**
 * Thrown (before anything is written) when an action cannot be queued: `reason` 'offline' = there is no connection
 * (OFFLINE_REFUSED_MESSAGE); 'outbox' = we are online but earlier records are still waiting (OUTBOX_BUSY_MESSAGE), so
 * a write that cannot be queued behind them must wait.
 */
export class OfflineRefusedError extends Error {
  readonly code = 'OFFLINE_REFUSED'
  readonly reason: 'offline' | 'outbox'
  constructor(reason: 'offline' | 'outbox') {
    super(reason === 'offline' ? OFFLINE_REFUSED_MESSAGE : OUTBOX_BUSY_MESSAGE)
    this.name = 'OfflineRefusedError'
    this.reason = reason
  }
}

export type OutboxKind = 'insert' | 'update'
/** pending = waits for its turn; held = the server refused it (or the row changed elsewhere): needs a decision */
export type OutboxState = 'pending' | 'held'

export interface OutboxEntry {
  id: string
  /** strictly increasing: the order in which the entries are sent */
  seq: number
  /** the entries of one insertMany share it (they are still sent one by one); null otherwise */
  groupId: string | null
  createdAt: string
  kind: OutboxKind
  table: TableName
  /** the row this entry creates or changes */
  rowId: string
  orgId: string | null
  /** insert: the row exactly as it is sent (caller's values plus the client-made id) */
  row: Record<string, unknown> | null
  /** insert: the complete row as shown on the device (defaults, timestamps; created_by null) */
  shown: Record<string, unknown> | null
  /** update: the patch as sent */
  patch: Record<string, unknown> | null
  /**
   * update: the row's updated_at as last known from the server when this was queued (null: the row was created by a
   * pending entry, or the table has no updated_at). The sender compares it with the server's before sending.
   */
  baseUpdatedAt: string | null
  state: OutboxState
  /** Indonesian text of why the entry is held; null while pending */
  holdReason: string | null
  /** how many times the server refused it */
  attempts: number
}

interface StoredOutbox {
  nextSeq: number
  entries: OutboxEntry[]
}

export interface OutboxSnapshot {
  entries: readonly OutboxEntry[]
  pending: number
  held: number
  total: number
}

const EMPTY_SNAPSHOT: OutboxSnapshot = { entries: [], pending: 0, held: 0, total: 0 }

export type OutboxEvent = 'queued' | 'retried' | 'discarded'

/** What a change of the queue may touch: the queue itself and, in the same step, the device's copy of the tables. */
export interface OutboxContext {
  state: StoredOutbox
  step: MirrorStep
  /** writes the queue now; call it BEFORE writing rows, so a failure leaves a queued entry rather than a lone row */
  save(): Promise<void>
}

const bySeq = (a: OutboxEntry, b: OutboxEntry) => a.seq - b.seq

function snapshotOf(entries: readonly OutboxEntry[]): OutboxSnapshot {
  if (entries.length === 0) return EMPTY_SNAPSHOT
  const held = entries.filter((e) => e.state === 'held').length
  return { entries, pending: entries.length - held, held, total: entries.length }
}

export class Outbox {
  readonly mirror: Mirror
  private snap: OutboxSnapshot = EMPTY_SNAPSHOT
  private loadedOnce: Promise<void> | null = null
  /** bumped by every clear, so a read that started before it cannot bring the old queue back */
  private epoch = 0
  private readonly listeners = new Set<() => void>()
  private readonly eventListeners = new Set<(event: OutboxEvent) => void>()

  constructor(mirror: Mirror = getMirror()) {
    this.mirror = mirror
    // refreshes of the copy put the pending rows back on top (see reapplyTable)
    mirror.setReapplyHook((table, step) => reapplyTable(table, step))
    mirror.onClear(() => {
      this.epoch++
      this.loadedOnce = null
      this.setEntries([])
    })
  }

  // ----- what the screens read -----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): OutboxSnapshot => this.snap

  /** Reads the queue from the device once (later calls wait for the same read). */
  load(): Promise<void> {
    if (!this.loadedOnce) {
      this.loadedOnce = this.reload().catch((err) => {
        this.loadedOnce = null
        throw err
      })
    }
    return this.loadedOnce
  }

  /** Reads the queue from the device again (another tab may have changed it). */
  async reload(): Promise<void> {
    const epoch = this.epoch
    const stored = await this.mirror.exclusive((step) => readStored(step))
    if (stored && epoch === this.epoch) this.setEntries(stored.entries)
  }

  /** The cached queue (read from the device on first use). */
  async cached(): Promise<readonly OutboxEntry[]> {
    await this.load()
    return this.snap.entries
  }

  /** The queue as it is on the device right now, in sending order. */
  async entries(): Promise<OutboxEntry[]> {
    const stored = await this.mirror.exclusive((step) => readStored(step))
    return stored ? [...stored.entries].sort(bySeq) : []
  }

  async isEmpty(): Promise<boolean> {
    return (await this.entries()).length === 0
  }

  /** Called when something was queued, retried or discarded; the sender wakes up on it. */
  onEvent(listener: (event: OutboxEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  notify(event: OutboxEvent): void {
    for (const listener of [...this.eventListeners]) {
      try {
        listener(event)
      } catch {
        /* a listener must not break the write */
      }
    }
  }

  private setEntries(entries: readonly OutboxEntry[]): void {
    const next = snapshotOf([...entries].sort(bySeq))
    if (next === EMPTY_SNAPSHOT && this.snap === EMPTY_SNAPSHOT) return
    this.snap = next
    for (const listener of [...this.listeners]) listener()
  }

  // ----- changes (one step each) -----

  /**
   * Internal. Runs `fn` as one step of the mirror's queue with the stored queue in hand and saves it afterwards. With
   * `generation`, a step that finds the device cleared since returns undefined without running.
   */
  async mutate<T>(fn: (ctx: OutboxContext) => Promise<T>, generation?: number): Promise<T | undefined> {
    let committed: OutboxEntry[] | null = null
    const result = await this.mirror.exclusive(async (step) => {
      const state = (await readStored(step)) ?? { nextSeq: 1, entries: [] }
      const save = () => step.setKey(OUTBOX_KEY, state)
      const value = await fn({ state, step, save })
      await save()
      committed = state.entries
      return value
    }, generation)
    if (committed) this.setEntries(committed)
    return result
  }

  /** A held entry goes back to pending. Returns false when there is no such entry. */
  async retry(id: string): Promise<boolean> {
    const found = await this.mutate(async ({ state }) => {
      const entry = state.entries.find((e) => e.id === id)
      if (!entry) return false
      entry.state = 'pending'
      entry.holdReason = null
      return true
    })
    if (found) this.notify('retried')
    return found === true
  }

  /** Dry run of discard: the entry and every later entry that depends on it, in sending order. */
  async previewDiscard(id: string): Promise<OutboxEntry[]> {
    return discardCascade(await this.entries(), id)
  }

  /**
   * Removes the entry and what depends on it (discardCascade). The rows those inserts created leave the device copy
   * at once and the invoice status is worked out again from the payments that remain; a discarded update leaves its
   * values in the copy until the next refresh from the server (which the sender runs when the queue is empty).
   */
  async discard(id: string): Promise<OutboxEntry[]> {
    const gone = await this.mutate(async ({ state, step, save }) => {
      const cascade = discardCascade(state.entries, id)
      if (cascade.length === 0) return []
      const ids = new Set(cascade.map((e) => e.id))
      state.entries = state.entries.filter((e) => !ids.has(e.id))
      await save()
      const touched = new Set<TableName>()
      const invoiceIds = new Set<string>()
      for (const entry of cascade) {
        if (entry.kind !== 'insert') continue
        const rows = await step.rows(entry.table)
        if (!(entry.rowId in rows)) continue
        delete rows[entry.rowId]
        await step.put(entry.table, rows)
        touched.add(entry.table)
        const invoiceId = entry.table === 'payments' ? entry.shown?.invoice_id : null
        if (typeof invoiceId === 'string') invoiceIds.add(invoiceId)
      }
      await recalcInvoiceStatuses(step, state.entries, invoiceIds)
      return cascade
    })
    if (gone && gone.length > 0) this.notify('discarded')
    return gone ?? []
  }

  /**
   * The sender delivered `entryId`: it leaves the queue and the server's row (when it has one) replaces the local row
   * in the copy, in one step. For an update the server's new updated_at becomes the base of later updates of the
   * same row. Returns false when the entry was already gone or the device was cleared meanwhile.
   */
  async complete(entryId: string, serverRow: Record<string, unknown> | null, generation: number): Promise<boolean> {
    const done = await this.mutate(async ({ state, step, save }) => {
      const index = state.entries.findIndex((e) => e.id === entryId)
      if (index < 0) return false
      const [entry] = state.entries.splice(index, 1)
      const newBase = entry.kind === 'update' && serverRow && typeof serverRow.updated_at === 'string' ? serverRow.updated_at : null
      if (newBase) {
        for (const later of state.entries) {
          if (later.kind === 'update' && later.table === entry.table && later.rowId === entry.rowId && later.baseUpdatedAt !== null) later.baseUpdatedAt = newBase
        }
      }
      await save()
      if (serverRow) {
        const rows = await step.rows(entry.table)
        rows[entry.rowId] = serverRow
        await step.put(entry.table, rows, { confirmed: true })
      }
      await reapplyTable(entry.table, step, state.entries)
      return true
    }, generation)
    return done === true
  }

  /** The server refused the entry: it stays queued, marked held with the reason, and blocks the ones after it. */
  async hold(entryId: string, reason: string, generation: number): Promise<void> {
    await this.mutate(async ({ state }) => {
      const entry = state.entries.find((e) => e.id === entryId)
      if (!entry) return
      entry.state = 'held'
      entry.holdReason = reason
      entry.attempts += 1
    }, generation)
  }

  /** An invoice number was taken: the entry, its local row and the copy get the new number. Returns the entry. */
  async renumber(entryId: string, invoiceNumber: string, generation: number): Promise<OutboxEntry | null> {
    const updated = await this.mutate(async ({ state, step, save }) => {
      const entry = state.entries.find((e) => e.id === entryId)
      if (!entry || entry.table !== 'invoices' || !entry.row) return null
      entry.row = { ...entry.row, invoice_number: invoiceNumber }
      if (entry.shown) entry.shown = { ...entry.shown, invoice_number: invoiceNumber }
      await save()
      const rows = await step.rows('invoices')
      if (rows[entry.rowId]) {
        rows[entry.rowId] = { ...rows[entry.rowId], invoice_number: invoiceNumber }
        await step.put('invoices', rows)
      }
      return structuredClone(entry)
    }, generation)
    return updated ?? null
  }
}

async function readStored(step: MirrorStep): Promise<StoredOutbox | undefined> {
  const stored = await step.getKey<StoredOutbox>(OUTBOX_KEY)
  if (!stored) return undefined
  return { nextSeq: stored.nextSeq, entries: [...stored.entries].sort(bySeq) }
}

// ---------- discard rules ----------

/** String values of a row or patch (the foreign keys among them), without the row's own id. */
function referencedValues(entry: OutboxEntry): string[] {
  const source = entry.kind === 'insert' ? entry.row : entry.patch
  if (!source) return []
  return Object.entries(source)
    .filter(([key, value]) => typeof value === 'string' && !(entry.kind === 'insert' && key === 'id'))
    .map(([, value]) => value as string)
}

/**
 * What discarding `id` takes with it: the entry itself and every LATER entry that refers to the same row, and, when an
 * entry removed this way is an insert, every later entry whose row or patch holds that new id as a value (a foreign
 * key: the payment of a discarded invoice, the invoice of a discarded lease, ...), repeated down the chain.
 */
export function discardCascade(entries: readonly OutboxEntry[], id: string): OutboxEntry[] {
  const ordered = [...entries].sort(bySeq)
  const first = ordered.find((e) => e.id === id)
  if (!first) return []
  const rowIds = new Set<string>([first.rowId])
  const keyIds = new Set<string>(first.kind === 'insert' ? [first.rowId] : [])
  const out: OutboxEntry[] = [first]
  for (const entry of ordered) {
    if (entry.seq <= first.seq) continue
    const dependent = rowIds.has(entry.rowId) || referencedValues(entry).some((v) => keyIds.has(v))
    if (!dependent) continue
    out.push(entry)
    rowIds.add(entry.rowId)
    if (entry.kind === 'insert') keyIds.add(entry.rowId)
  }
  return out
}

// ---------- applying the queue to rows ----------

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Derives the status of the invoices that have a pending rent payment (plus `extraIds`) from the payments held. */
async function recalcInvoiceStatuses(step: MirrorStep, entries: readonly OutboxEntry[], extraIds: ReadonlySet<string> = new Set()): Promise<void> {
  const pendingPayments = entries.filter((e) => e.kind === 'insert' && e.table === 'payments' && e.shown)
  const ids = new Set<string>(extraIds)
  for (const e of pendingPayments) {
    const invoiceId = e.shown?.invoice_id
    if (typeof invoiceId === 'string' && e.shown?.kind === 'rent') ids.add(invoiceId)
  }
  if (ids.size === 0) return
  const invoices = await step.rows('invoices')
  const payments = await step.rows('payments')
  for (const e of pendingPayments) if (e.shown && !payments[e.rowId]) payments[e.rowId] = e.shown
  const all = Object.values(payments) as unknown as Payment[]
  let changed = false
  for (const id of ids) {
    const invoice = invoices[id] as unknown as Invoice | undefined
    if (!invoice) continue
    const status = deriveInvoiceStatus(invoice.total_amount, paidAmountFor(id, all), invoice.status)
    if (status !== invoice.status) {
      invoices[id] = { ...(invoice as unknown as Record<string, unknown>), status }
      changed = true
    }
  }
  if (changed) await step.put('invoices', invoices)
}

/**
 * Puts the pending entries of `table` on top of the rows the device holds: a pending insert is added unless the row
 * is there already (the server returned it), a pending patch is applied; for invoices and payments the status of an
 * invoice with a pending payment is worked out from its payments. Idempotent. Runs as the mirror's hook after every
 * server answer written to the copy, and after every queued write.
 */
export async function reapplyTable(table: TableName, step: MirrorStep, entries?: readonly OutboxEntry[]): Promise<void> {
  const all = entries ?? (await readStored(step))?.entries ?? []
  if (all.length === 0) return
  const mine = all.filter((e) => e.table === table)
  if (mine.length > 0) {
    const rows = await step.rows(table)
    let changed = false
    for (const entry of mine) {
      if (entry.kind === 'insert') {
        if (!rows[entry.rowId] && entry.shown) {
          rows[entry.rowId] = { ...entry.shown }
          changed = true
        }
      } else if (rows[entry.rowId] && entry.patch) {
        const next = { ...rows[entry.rowId], ...entry.patch }
        if (!sameJson(next, rows[entry.rowId])) {
          rows[entry.rowId] = next
          changed = true
        }
      }
    }
    if (changed) await step.put(table, rows)
  }
  if (table === 'invoices' || table === 'payments') await recalcInvoiceStatuses(step, all)
}

/**
 * A list answer (from the server or from the device) with the pending entries on top: pending inserts of the table
 * are added unless the answer has that id, pending patches are applied, the status of an invoice with a pending
 * payment is derived (`payments` = the payments the device holds, the pending ones are added), then where/gte/lte,
 * order and limit are applied again with the id tiebreak. Without entries for the table the answer is returned as is.
 */
export function overlayRows<T extends TableName>(
  entries: readonly OutboxEntry[],
  table: T,
  rows: Row<T>[],
  opts?: ListOptions<Row<T>>,
  payments: readonly Record<string, unknown>[] = [],
): Row<T>[] {
  const mine = entries.filter((e) => e.table === table).sort(bySeq)
  const pendingPayments = table === 'invoices' ? entries.filter((e) => e.table === 'payments' && e.kind === 'insert' && e.shown) : []
  if (mine.length === 0 && pendingPayments.length === 0) return rows
  const byId = new Map<string, Record<string, unknown>>()
  for (const row of rows as unknown as Record<string, unknown>[]) byId.set(String(row.id), { ...row })
  for (const entry of mine) {
    if (entry.kind === 'insert') {
      if (!byId.has(entry.rowId) && entry.shown) byId.set(entry.rowId, { ...entry.shown })
    } else {
      const current = byId.get(entry.rowId)
      if (current && entry.patch) byId.set(entry.rowId, { ...current, ...entry.patch })
    }
  }
  if (pendingPayments.length > 0) {
    const union = new Map<string, Record<string, unknown>>()
    for (const p of payments) union.set(String(p.id), p)
    for (const e of pendingPayments) union.set(e.rowId, e.shown as Record<string, unknown>)
    const all = [...union.values()] as unknown as Payment[]
    const ids = new Set(pendingPayments.filter((e) => e.shown?.kind === 'rent').map((e) => String(e.shown?.invoice_id)))
    for (const id of ids) {
      const invoice = byId.get(id) as unknown as Invoice | undefined
      if (!invoice) continue
      const status = deriveInvoiceStatus(invoice.total_amount, paidAmountFor(id, all), invoice.status)
      if (status !== invoice.status) byId.set(id, { ...(invoice as unknown as Record<string, unknown>), status })
    }
  }
  return applyListOptions([...byId.values()] as unknown as Row<T>[], opts, { tiebreakById: true })
}

/** One row (a get) with the pending entries on top; null stays null unless a pending insert made the row. */
export function overlayRow<T extends TableName>(
  entries: readonly OutboxEntry[],
  table: T,
  id: string,
  row: Row<T> | null,
  payments: readonly Record<string, unknown>[] = [],
): Row<T> | null {
  const touched = entries.some((e) => e.table === table || (table === 'invoices' && e.table === 'payments'))
  if (!touched) return row
  return overlayRows(entries, table, row ? [row] : [], undefined, payments).find((r) => (r as { id: string }).id === id) ?? null
}

/** A short Indonesian label of what an entry does, for the "Belum terkirim" list. */
export function describeEntry(entry: OutboxEntry): string {
  const rp = (n: unknown) => formatRupiah(Number(n ?? 0))
  const source = (entry.shown ?? entry.row ?? entry.patch ?? {}) as Record<string, unknown>
  const verb = entry.kind === 'insert' ? 'Tambah' : 'Ubah'
  switch (entry.table) {
    case 'payments':
      return `${verb} pembayaran ${rp(source.amount)}`
    case 'expenses':
      return `${verb} pengeluaran ${rp(source.amount)}${source.description ? ` (${String(source.description)})` : ''}`
    case 'invoices':
      return `${verb} tagihan${source.invoice_number ? ` ${String(source.invoice_number)}` : ''}`
    case 'tenants':
      return `${verb} penghuni${source.full_name ? ` ${String(source.full_name)}` : ''}`
    case 'leases':
      return `${verb} sewa`
    case 'lease_addons':
      return `${verb} biaya tambahan sewa`
    case 'waitlist':
      return `${verb} daftar tunggu${source.name ? ` ${String(source.name)}` : ''}`
    default:
      return `${verb} data (${entry.table})`
  }
}

// ---------- the device's outbox ----------

let shared: Outbox | null = null

/** The device's outbox (one per page, bound to the device's mirror). */
export function getOutbox(): Outbox {
  const mirror = getMirror()
  if (!shared || shared.mirror !== mirror) {
    shared = new Outbox(mirror)
    void shared.load().catch(() => undefined)
  }
  return shared
}

/** Test helper. */
export function setOutboxForTests(outbox: Outbox | null): void {
  shared = outbox
}

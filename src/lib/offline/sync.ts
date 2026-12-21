/**
 * The sender of the outbox (SPEC 7.35, phase 2): delivers the queued writes to the server strictly in order, one at a
 * time, straight to the remote repo (never through the queueing path).
 *
 * API for the app:
 *   OfflineRepo.startSync(orgId)       starts the sender (returns the stop function); call it once the organisation is
 *                                      known. Runs at once, on the browser's 'online' event, right after a write was
 *                                      queued while online, and every 30 s while entries wait and the browser is online.
 *   syncNow()                          the manual "Sinkronkan" button: one run now; resolves with its SyncResult
 *   subscribeSync(cb) / getSyncState() for React `useSyncExternalStore`; SyncState = { pending, held, running,
 *                                      lastResult, renumbered }; `renumbered` lists the invoices whose number was taken
 *                                      and changed during the last run that sent anything (old -> new), until
 *                                      dismissRenumbered()
 *   onSynced(cb)                       called after the queue was emptied and the copy refreshed from the server: the
 *                                      app invalidates all its queries there. Returns the unsubscribe function.
 *   retry / discard                    on the outbox (outbox.ts): a held entry stays held until one of them is chosen
 *
 * Rules of a run:
 *   - one run at a time (a second syncNow() gets the run already going; across tabs navigator.locks when there is one)
 *   - insert: success removes the entry and puts the server's row in the copy. "Duplicate primary key" = the row is on
 *     the server already (a lost response): it is read back and counted as delivered. "Nomor tagihan sudah dipakai":
 *     the next free number of that invoice's month is worked out from the server's invoices and the insert is tried
 *     again (at most 3 times); the change is recorded.
 *   - a rent payment is first checked against the server: its invoice must still exist (not void) and the rent payments
 *     the server already holds for it (made from another device meanwhile) plus this one must not exceed the total,
 *     otherwise the entry is held ("hold and ask", the owner's rule) and nothing is sent. After a payment was delivered
 *     the invoice is read back (the database trigger moved its updated_at) and becomes the base of later updates of it.
 *   - update: with a base updated_at the server's row is read first: gone -> held; changed since (updated_at differs)
 *     and a patched field differs -> held; all patched fields already equal -> delivered. After a success the new
 *     updated_at becomes the base of the later updates of the same row.
 *   - a failed fetch ends the run quietly (nothing is held); any other error holds THAT entry with the text of the
 *     error and ends the run, so later entries stay pending and the order is kept.
 *   - when the queue is empty the whole copy is refreshed from the server, then the onSynced listeners are called.
 */
import { invoiceNumber, nextInvoiceSequence, outstandingFor } from '../../domain/billing'
import type { Invoice, Payment, Row, TableName } from '../../types/db'
import { formatRupiah } from '../format'
import { isFetchFailure } from '../networkError'
import type { Repo } from '../repo/types'
import type { Mirror } from './mirror'
import { getOutbox, type Outbox, type OutboxEntry, type OutboxSnapshot } from './outbox'

export const SYNC_EVERY_MS = 30_000
const LOCK_NAME = 'woombad-outbox-sync'
const MAX_RENUMBERS = 3

export const HOLD_MISSING_MESSAGE = 'Data ini sudah tidak ada di server.'
export const HOLD_CHANGED_MESSAGE = 'Data ini sudah diubah dari perangkat lain.'
export const HOLD_HIDDEN_MESSAGE = 'Data ini sudah ada di server tetapi tidak bisa dibaca. Periksa izin akun ini.'
export const HOLD_INVOICE_GONE_MESSAGE = 'Tagihan ini sudah tidak ada atau dibatalkan di server.'
export const holdOverpaidMessage = (left: number) => `Tagihan ini sudah dibayar dari perangkat lain. Sisa di server: ${formatRupiah(left)}.`
const NUMBER_TAKEN_RE = /Nomor tagihan sudah dipakai/i

export interface RenumberedInvoice {
  entryId: string
  invoiceId: string
  from: string
  to: string
}

/** idle = nothing to do; done = the queue is empty; offline = fetch failed, will retry; held = blocked on a held entry */
export type SyncOutcome = 'idle' | 'done' | 'offline' | 'held' | 'busy' | 'stopped'

export interface SyncResult {
  at: string
  outcome: SyncOutcome
  /** entries delivered in this run */
  sent: number
  heldEntryId: string | null
  heldReason: string | null
}

interface SyncInfo {
  running: boolean
  lastResult: SyncResult | null
  renumbered: readonly RenumberedInvoice[]
}

export interface SyncState {
  pending: number
  held: number
  running: boolean
  lastResult: SyncResult | null
  renumbered: readonly RenumberedInvoice[]
}

/** The part of navigator.locks the sender uses. */
export interface LockManagerLike {
  request<T>(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<T>): Promise<T>
}

export interface SyncOptions {
  remote: Repo
  mirror: Mirror
  outbox: Outbox
  orgId: string
  /** tests: the browser's connection state (default navigator.onLine !== false) */
  isOnline?: () => boolean
  /** tests: cross-tab lock (default navigator.locks when the browser has it) */
  locks?: LockManagerLike | null
  intervalMs?: number
}

const defaultOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false
const defaultLocks = (): LockManagerLike | null => {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockManagerLike }).locks
  return locks && typeof locks.request === 'function' ? locks : null
}

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err))

/** The raw Postgres message of a repeated primary key: the SupabaseRepo passes it on untranslated. */
function isDuplicateKey(message: string, table: TableName): boolean {
  return new RegExp(`duplicate key value violates unique constraint "${table}_pkey"`, 'i').test(message)
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return (a ?? null) === (b ?? null)
  return JSON.stringify(a) === JSON.stringify(b)
}

/** A step of a run: delivered (the entry is gone), or the run must end. */
type Step = { kind: 'sent' } | { kind: 'network' } | { kind: 'held'; entry: OutboxEntry; reason: string } | { kind: 'cleared' }

export class OutboxSync {
  private readonly remote: Repo
  private readonly mirror: Mirror
  private readonly outbox: Outbox
  private readonly orgId: string
  private readonly isOnline: () => boolean
  private readonly locks: LockManagerLike | null
  private readonly intervalMs: number

  private inflight: Promise<SyncResult> | null = null
  /** a run was asked for while one was going: the entry may have been queued after that run looked at the queue */
  private again = false
  private stopped = false
  private needsRefresh = false
  private info: SyncInfo = { running: false, lastResult: null, renumbered: [] }
  private composite: { key: [OutboxSnapshot, SyncInfo]; value: SyncState } | null = null
  private readonly listeners = new Set<() => void>()
  private readonly syncedListeners = new Set<() => void>()

  constructor(options: SyncOptions) {
    this.remote = options.remote
    this.mirror = options.mirror
    this.outbox = options.outbox
    this.orgId = options.orgId
    this.isOnline = options.isOnline ?? defaultOnline
    this.locks = options.locks === undefined ? defaultLocks() : options.locks
    this.intervalMs = options.intervalMs ?? SYNC_EVERY_MS
  }

  // ----- state for the screens -----

  getState = (): SyncState => {
    const snapshot = this.outbox.getSnapshot()
    if (!this.composite || this.composite.key[0] !== snapshot || this.composite.key[1] !== this.info) {
      this.composite = { key: [snapshot, this.info], value: { pending: snapshot.pending, held: snapshot.held, ...this.info } }
    }
    return this.composite.value
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    const unsubscribe = this.outbox.subscribe(listener)
    return () => {
      this.listeners.delete(listener)
      unsubscribe()
    }
  }

  onSynced = (listener: () => void): (() => void) => {
    this.syncedListeners.add(listener)
    return () => this.syncedListeners.delete(listener)
  }

  dismissRenumbered = (): void => this.setInfo({ renumbered: [] })

  private setInfo(patch: Partial<SyncInfo>): void {
    this.info = { ...this.info, ...patch }
    for (const listener of [...this.listeners]) listener()
    if (active === this) emitActive()
  }

  // ----- triggers -----

  /** Starts the triggers; returns the stop function. */
  start(): () => void {
    this.stopped = false
    const onOnline = () => void this.run()
    globalThis.addEventListener?.('online', onOnline)
    const offEvents = this.outbox.onEvent((event, discarded) => {
      if (event === 'discarded') {
        this.needsRefresh = true
        void this.rereadDiscarded(discarded ?? [])
      }
      void this.run()
    })
    const timer = setInterval(() => void this.tick(), this.intervalMs)
    setActive(this)
    void this.run()
    return () => {
      this.stopped = true
      clearInterval(timer)
      offEvents()
      globalThis.removeEventListener?.('online', onOnline)
      clearActive(this)
    }
  }

  /** Every 30 s: another tab may have changed the queue; send when something is waiting and the browser is online. */
  private async tick(): Promise<void> {
    try {
      await this.outbox.reload()
    } catch {
      return
    }
    if (this.outbox.getSnapshot().pending > 0) await this.run()
  }

  /**
   * Right after a discard (online): the rows the discarded updates had changed are read from the server again, so the
   * screen shows what the server has even while other records still wait. The full refresh after an empty queue
   * does the same for everything else. A failed read is left to that refresh.
   */
  private async rereadDiscarded(entries: readonly OutboxEntry[]): Promise<void> {
    if (!this.isOnline()) return
    const seen = new Set<string>()
    for (const entry of entries) {
      const key = `${entry.table}:${entry.rowId}`
      if (entry.kind !== 'update' || seen.has(key)) continue
      seen.add(key)
      try {
        const token = this.mirror.begin(entry.table)
        const row = await this.remote.get(entry.table, entry.rowId)
        await this.mirror.applyGet(entry.table, entry.rowId, row, token)
      } catch {
        /* offline or refused: the refresh once the queue is empty reads it */
      }
    }
  }

  // ----- the run -----

  /** One run (or the one already going). Never throws. */
  run(): Promise<SyncResult> {
    if (this.inflight) {
      this.again = true
      return this.inflight
    }
    this.inflight = this.runOnce()
      .catch((): SyncResult => this.result('offline', 0))
      .finally(() => {
        this.inflight = null
        // asked for again meanwhile: look at the queue once more (an empty or blocked queue ends at once)
        if (this.again) {
          this.again = false
          if (!this.stopped) void this.run()
        }
      })
    return this.inflight
  }

  private result(outcome: SyncOutcome, sent: number, held: { entry: OutboxEntry; reason: string } | null = null): SyncResult {
    return { at: new Date().toISOString(), outcome, sent, heldEntryId: held?.entry.id ?? null, heldReason: held?.reason ?? null }
  }

  private async runOnce(): Promise<SyncResult> {
    if (this.stopped) return this.result('stopped', 0)
    if (!this.isOnline()) return this.result('offline', 0)
    if (this.locks) return this.locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => (lock ? this.drain() : this.result('busy', 0)))
    return this.drain()
  }

  private async drain(): Promise<SyncResult> {
    const generation = this.mirror.generation
    const first = await this.outbox.entries()
    if (first.length === 0 && !this.needsRefresh) return this.result('idle', 0)
    this.setInfo({ running: true, ...(first.length > 0 ? { renumbered: [] } : {}) })
    let sent = 0
    let result: SyncResult | null = null
    try {
      while (!result) {
        if (this.stopped) {
          result = this.result('stopped', sent)
          break
        }
        const [entry] = await this.outbox.entries()
        if (!entry) break
        if (this.mirror.generation !== generation) {
          result = this.result('stopped', sent)
          break
        }
        if (entry.state === 'held') {
          result = this.result('held', sent, { entry, reason: entry.holdReason ?? '' })
          break
        }
        const step = await this.sendEntry(entry, generation)
        if (step.kind === 'sent') sent++
        else if (step.kind === 'network') result = this.result('offline', sent)
        else if (step.kind === 'cleared') result = this.result('stopped', sent)
        else result = this.result('held', sent, step)
      }
      if (!result) {
        // empty: read everything from the server again, then tell the app (its screens re-read)
        this.needsRefresh = false
        await this.mirror.refreshAll(this.orgId, this.remote).catch(() => undefined)
        result = this.result('done', sent)
        for (const listener of [...this.syncedListeners]) {
          try {
            listener()
          } catch {
            /* a listener must not end the run */
          }
        }
      }
      return result
    } finally {
      this.setInfo({ running: false, ...(result ? { lastResult: result } : {}) })
    }
  }

  // ----- one entry -----

  private async hold(entry: OutboxEntry, reason: string, generation: number): Promise<Step> {
    await this.outbox.hold(entry.id, reason, generation)
    return { kind: 'held', entry, reason }
  }

  private async finish(entry: OutboxEntry, serverRow: Row<TableName> | null, generation: number): Promise<Step> {
    const done = await this.outbox.complete(entry.id, serverRow as Record<string, unknown> | null, generation)
    return done ? { kind: 'sent' } : { kind: 'cleared' }
  }

  private async sendEntry(entry: OutboxEntry, generation: number): Promise<Step> {
    return entry.kind === 'insert' ? this.sendInsert(entry, generation) : this.sendUpdate(entry, generation)
  }

  private async sendInsert(entry: OutboxEntry, generation: number): Promise<Step> {
    const invoiceId = entry.table === 'payments' ? entry.row?.invoice_id : null
    if (typeof invoiceId === 'string' && entry.row?.kind === 'rent') {
      try {
        const reason = await this.overpaidReason(entry, invoiceId)
        if (reason) return await this.hold(entry, reason, generation)
      } catch (err) {
        if (isFetchFailure(err)) return { kind: 'network' }
        return this.hold(entry, messageOf(err), generation)
      }
    }
    const step = await this.deliverInsert(entry, generation)
    if (step.kind === 'sent' && typeof invoiceId === 'string') await this.adoptInvoice(invoiceId, generation)
    return step
  }

  /**
   * "Hold and ask": a rent payment queued here must not land on top of payments made from another device when that
   * would pay the invoice twice. The server's invoice (total_amount already has the discount in it) and its rent
   * payments, this entry's own row left out (a repeat of a send whose answer was lost), decide. null = it fits.
   */
  private async overpaidReason(entry: OutboxEntry, invoiceId: string): Promise<string | null> {
    const invoice = (await this.remote.get('invoices', invoiceId)) as Invoice | null
    if (!invoice || invoice.status === 'void') return HOLD_INVOICE_GONE_MESSAGE
    const payments = ((await this.remote.list('payments', { where: { invoice_id: invoiceId } as never })) as Payment[]).filter((p) => p.id !== entry.rowId)
    const left = outstandingFor(invoice, payments)
    return Number(entry.row?.amount ?? 0) > left ? holdOverpaidMessage(left) : null
  }

  /** A payment was delivered: the trigger moved its invoice's updated_at. Read the invoice back so later updates are not held falsely. */
  private async adoptInvoice(invoiceId: string, generation: number): Promise<void> {
    try {
      const invoice = await this.remote.get('invoices', invoiceId)
      if (invoice) await this.outbox.adoptServerRow('invoices', invoice as unknown as Record<string, unknown>, generation)
    } catch {
      /* the payment is delivered either way; the refresh after the queue is empty brings the invoice */
    }
  }

  private async deliverInsert(entry: OutboxEntry, generation: number): Promise<Step> {
    const sendRow = () => this.remote.insert(entry.table, entry.row as never)
    try {
      return await this.finish(entry, await sendRow(), generation)
    } catch (err) {
      if (isFetchFailure(err)) return { kind: 'network' }
      const message = messageOf(err)
      try {
        if (isDuplicateKey(message, entry.table)) return await this.alreadyThere(entry, generation)
        if (entry.table === 'invoices' && NUMBER_TAKEN_RE.test(message)) return await this.renumberAndSend(entry, generation)
      } catch (inner) {
        if (isFetchFailure(inner)) return { kind: 'network' }
        return this.hold(entry, messageOf(inner), generation)
      }
      return this.hold(entry, message, generation)
    }
  }

  /** The insert was refused as a repeat: the row is the one this entry sent (a response was lost). Read it back. */
  private async alreadyThere(entry: OutboxEntry, generation: number): Promise<Step> {
    const row = await this.remote.get(entry.table, entry.rowId)
    if (!row) return this.hold(entry, HOLD_HIDDEN_MESSAGE, generation)
    return this.finish(entry, row, generation)
  }

  /**
   * The invoice number is taken (another device issued it first). If the row is ours after all (a lost response whose
   * repeat hit the number index first) it is delivered; otherwise the next free number of the month is taken from the
   * server's invoices, written into the entry and the copy, and the insert is tried again.
   */
  private async renumberAndSend(entry: OutboxEntry, generation: number): Promise<Step> {
    const original = String(entry.row?.invoice_number ?? '')
    let current = entry
    for (let attempt = 0; attempt < MAX_RENUMBERS; attempt++) {
      const existing = await this.remote.get('invoices', entry.rowId)
      if (existing) return this.delivered(entry, original, existing, generation)
      const orgInvoices = (await this.remote.list('invoices', { where: { org_id: entry.orgId ?? this.orgId } as never })) as Invoice[]
      const periodStart = String(current.row?.period_start ?? '')
      const next = invoiceNumber(periodStart, nextInvoiceSequence(periodStart, orgInvoices))
      const renumbered = await this.outbox.renumber(entry.id, next, generation)
      if (!renumbered) return { kind: 'cleared' }
      current = renumbered
      try {
        return await this.delivered(entry, original, await this.remote.insert('invoices', current.row as never), generation)
      } catch (err) {
        if (isFetchFailure(err)) return { kind: 'network' }
        const message = messageOf(err)
        if (NUMBER_TAKEN_RE.test(message)) continue
        if (isDuplicateKey(message, 'invoices')) return await this.alreadyThere(current, generation)
        return this.hold(current, message, generation)
      }
    }
    return this.hold(current, 'Nomor tagihan sudah dipakai. Coba lagi.', generation)
  }

  /** Delivered after a change of number: remember old -> new for the screen. */
  private async delivered(entry: OutboxEntry, original: string, row: Row<'invoices'>, generation: number): Promise<Step> {
    const step = await this.finish(entry, row, generation)
    if (step.kind === 'sent' && row.invoice_number !== original) {
      this.setInfo({ renumbered: [...this.info.renumbered, { entryId: entry.id, invoiceId: entry.rowId, from: original, to: row.invoice_number }] })
    }
    return step
  }

  private async sendUpdate(entry: OutboxEntry, generation: number): Promise<Step> {
    const patch = entry.patch ?? {}
    try {
      if (entry.baseUpdatedAt !== null) {
        const server = (await this.remote.get(entry.table, entry.rowId)) as Record<string, unknown> | null
        if (!server) return this.hold(entry, HOLD_MISSING_MESSAGE, generation)
        if (server.updated_at !== entry.baseUpdatedAt) {
          const applied = Object.entries(patch).every(([key, value]) => value === undefined || sameValue(server[key], value))
          // another device changed the row: only a patch that is already in it (this one, whose answer was lost) is delivered
          if (!applied) return this.hold(entry, HOLD_CHANGED_MESSAGE, generation)
          return await this.finish(entry, server as unknown as Row<TableName>, generation)
        }
      }
      const updated = await this.remote.update(entry.table, entry.rowId, patch as never, entry.orgId ?? undefined)
      return await this.finish(entry, updated, generation)
    } catch (err) {
      if (isFetchFailure(err)) return { kind: 'network' }
      return this.hold(entry, messageOf(err), generation)
    }
  }
}

// ---------- the app's sender (one per page) ----------

let active: OutboxSync | null = null
const activeListeners = new Set<() => void>()
const syncedListeners = new Set<() => void>()
let idleCache: { snapshot: OutboxSnapshot; value: SyncState } | null = null
let unsubscribeSynced: (() => void) | null = null

function emitActive(): void {
  for (const listener of [...activeListeners]) listener()
}

function setActive(sync: OutboxSync): void {
  active = sync
  unsubscribeSynced?.()
  unsubscribeSynced = sync.onSynced(() => {
    for (const listener of [...syncedListeners]) listener()
  })
  emitActive()
}

function clearActive(sync: OutboxSync): void {
  if (active !== sync) return
  active = null
  unsubscribeSynced?.()
  unsubscribeSynced = null
  emitActive()
}

/** Run the sender now (the "Sinkronkan" button). Without a started sender: resolves 'idle'. */
export function syncNow(): Promise<SyncResult> {
  return active ? active.run() : Promise.resolve({ at: new Date().toISOString(), outcome: 'idle', sent: 0, heldEntryId: null, heldReason: null })
}

export function getSyncState(): SyncState {
  if (active) return active.getState()
  const snapshot = getOutbox().getSnapshot()
  if (!idleCache || idleCache.snapshot !== snapshot) {
    idleCache = { snapshot, value: { pending: snapshot.pending, held: snapshot.held, running: false, lastResult: null, renumbered: [] } }
  }
  return idleCache.value
}

export function subscribeSync(listener: () => void): () => void {
  activeListeners.add(listener)
  // the sender's own changes arrive through emitActive (also when it starts or stops), the queue's through the outbox
  const offOutbox = getOutbox().subscribe(listener)
  return () => {
    activeListeners.delete(listener)
    offOutbox()
  }
}

export function onSynced(listener: () => void): () => void {
  syncedListeners.add(listener)
  return () => syncedListeners.delete(listener)
}

export function dismissRenumbered(): void {
  active?.dismissRenumbered()
}

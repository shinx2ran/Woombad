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
 *   - upload (a proof photo, SPEC 7.36): sent before the rows that use it, never overwriting; "already exists" = a lost
 *     response, delivered. `onProofDelivered` is told a photo's path once nothing queued uses it any more
 *   - one run at a time (a second syncNow() gets the run already going; across tabs navigator.locks when there is one)
 *   - insert: success removes the entry and puts the server's row in the copy. "Duplicate primary key" = the row is on
 *     the server already (a lost response): it is read back and counted as delivered. "Nomor tagihan sudah dipakai":
 *     the next free number of that invoice's month is worked out from the server's invoices and the insert is tried
 *     again (at most 3 times); the change is recorded.
 *   - a chat message (intake_messages, SPEC 7.36) is never held: it must not stop the records behind it. "Duplicate
 *     primary key" = delivered (not read back); any other refusal makes it wait (with the messages after it) for a later
 *     run, and it leaves the queue at its MAX_MESSAGE_REFUSALS'th refusal
 *   - a rent payment is first checked against the server: its invoice must still exist (not void) and the rent payments
 *     the server already holds for it (made from another device meanwhile) plus this one must not exceed the total,
 *     otherwise the entry is held ("hold and ask", the owner's rule) and nothing is sent. After a payment was delivered
 *     the invoice is read back (the database trigger moved its updated_at) and becomes the base of later updates of it.
 *   - update: with a base updated_at the server's row is read first: gone -> held; changed since (updated_at differs)
 *     and a patched field differs -> held; all patched fields already equal -> delivered. After a success the new
 *     updated_at becomes the base of the later updates of the same row.
 *   - a queued PAYMENT paid from the deposit (method 'deposit') is checked the same way against the deposit the server
 *     holds for the lease (depositBalance of the server's payments and expenses, this entry's own row left out).
 *   - ACTION PREFLIGHT: before the first still-queued entry of an action (actionGroup.ts) is sent, every entry of that
 *     action that can be checked without writing is checked (rows still there and unchanged, no booking of the room by
 *     another device, rent payments within the invoice, deposit payments within the deposit), once per run. If any
 *     check fails nothing of the action is sent: the action's first entry is held with the reason and the rest wait.
 *   - a failed fetch ends the run quietly (nothing is held); any other error holds THAT entry with the text of the
 *     error and ends the run, so later entries stay pending and the order is kept.
 *   - when the queue is empty the whole copy is refreshed from the server, then the onSynced listeners are called.
 */
import { depositBalance, invoiceNumber, nextInvoiceSequence, outstandingFor } from '../../domain/billing'
import { guardedNights, overlappingLease } from '../../domain/occupancy'
import type { Expense, Invoice, Lease, Payment, Row, TableName } from '../../types/db'
import { formatRupiah, todayISO } from '../format'
import { isFetchFailure } from '../networkError'
import { isAlreadyStored } from '../repo/proofFiles'
import type { Repo } from '../repo/types'
import type { Mirror } from './mirror'
import { getOutbox, type HoldCode, type Outbox, type OutboxEntry, type OutboxSnapshot } from './outbox'

export const SYNC_EVERY_MS = 30_000
const LOCK_NAME = 'woombad-outbox-sync'
const MAX_RENUMBERS = 3
export const MAX_MESSAGE_REFUSALS = 3

export const HOLD_MISSING_MESSAGE = 'Data ini sudah tidak ada di server.'
export const HOLD_CHANGED_MESSAGE = 'Data ini sudah diubah dari perangkat lain.'
export const HOLD_HIDDEN_MESSAGE = 'Data ini sudah ada di server tetapi tidak bisa dibaca. Periksa izin akun ini.'
export const HOLD_PHOTO_LOST_MESSAGE = 'Foto bukti tidak ada lagi di perangkat ini. Buang catatan ini lalu catat ulang.'
export const HOLD_LEASE_CANCELLED_MESSAGE = 'Sewa ini sudah dibatalkan, jadi uang jaminan ini belum dicatat. Periksa dengan pemilik apakah uangnya sudah dikembalikan.'
export const HOLD_LEASE_CANCELLED_RENT_MESSAGE = 'Sewa ini sudah dibatalkan, jadi uang ini belum dicatat. Periksa dengan pemilik apakah uangnya sudah dikembalikan.'
export const HOLD_LEASE_CANCELLED_BILL_MESSAGE = 'Sewa ini sudah dibatalkan, jadi tagihan ini belum dicatat. Periksa dengan pemilik: kalau memang harus ditagih, pemilik yang mencatatnya.'
export const HOLD_INVOICE_GONE_MESSAGE = 'Tagihan ini sudah tidak ada atau dibatalkan di server.'
export const holdOverpaidMessage = (left: number) => `Tagihan ini sudah dibayar dari perangkat lain. Sisa di server: ${formatRupiah(left)}.`
export const HOLD_ROOM_MESSAGE = 'Kamar ini sudah dipesan dari perangkat lain untuk tanggal tersebut.'
export const holdDepositMessage = (left: number) => `Deposit di server tidak cukup. Tersisa: ${formatRupiah(left)}.`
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
  /** the photo and every queued payment that uses it are on the server: the app has it checked (SPEC 7.36) */
  onProofDelivered?: (orgId: string, proofPath: string) => void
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

/** Every field of the patch already has the patched value in the server's row (this very patch, whose answer was lost). */
function alreadyApplied(patch: Record<string, unknown>, server: Record<string, unknown>): boolean {
  return Object.entries(patch).every(([key, value]) => value === undefined || sameValue(server[key], value))
}

/** A step of a run: delivered (the entry is gone), or the run must end. */
/** the server did not accept the login itself (401, "JWT expired"): nothing is said about what was sent */
const isAuthFailure = (message: string) => /\bJWT\b|\b401\b|\bunauthorized\b|PGRST30\d|token (?:is |has )?expired/i.test(message)

type Step = { kind: 'sent' } | { kind: 'dropped' } | { kind: 'skipped' } | { kind: 'network' } | { kind: 'held'; entry: OutboxEntry; reason: string } | { kind: 'cleared' }

export class OutboxSync {
  private readonly remote: Repo
  private readonly mirror: Mirror
  private readonly outbox: Outbox
  private readonly orgId: string
  private readonly isOnline: () => boolean
  private readonly locks: LockManagerLike | null
  private readonly intervalMs: number
  private readonly onProofDelivered: SyncOptions['onProofDelivered']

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
    this.onProofDelivered = options.onProofDelivered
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
    // the actions whose preflight passed in this run (once per action and run)
    const checked = new Set<string>()
    // proof photos of the payments delivered in this run
    const proofs = new Set<string>()
    // a chat message was refused: it and the messages after it wait for the next run, the records go on
    let chatWaits = false
    try {
      while (!result) {
        if (this.stopped) {
          result = this.result('stopped', sent)
          break
        }
        const queue = await this.outbox.entries()
        const entry = queue.find((e) => !chatWaits || e.table !== 'intake_messages')
        if (!entry) break
        if (this.mirror.generation !== generation) {
          result = this.result('stopped', sent)
          break
        }
        if (entry.state === 'held') {
          result = this.result('held', sent, { entry, reason: entry.holdReason ?? '' })
          break
        }
        if (entry.actionId && !checked.has(entry.actionId)) {
          const refused = await this.preflight(entry, queue, generation)
          if (refused) {
            if (refused.kind === 'network') result = this.result('offline', sent)
            else if (refused.kind === 'held') result = this.result('held', sent, refused)
            else result = this.result('stopped', sent)
            break
          }
          checked.add(entry.actionId)
        }
        const step = await this.sendEntry(entry, generation)
        if (step.kind === 'sent') {
          sent++
          const proofPath = entry.kind === 'insert' && entry.table === 'payments' ? entry.row?.proof_path : null
          if (typeof proofPath === 'string') proofs.add(proofPath)
        }
        else if (step.kind === 'network') result = this.result('offline', sent)
        // a refused chat message that left the queue: go on with the next entry
        else if (step.kind === 'dropped') continue
        else if (step.kind === 'skipped') chatWaits = true
        else if (step.kind === 'cleared') result = this.result('stopped', sent)
        else result = this.result('held', sent, step)
      }
      await this.reportProofs(proofs)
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

  /** Tells the app about each delivered photo that no queued entry uses any more (a payment still waiting = not yet). */
  private async reportProofs(proofs: ReadonlySet<string>): Promise<void> {
    if (proofs.size === 0 || !this.onProofDelivered) return
    try {
      const waiting = await this.outbox.entries()
      for (const path of proofs) {
        if (!waiting.some((e) => e.rowId === path || e.row?.proof_path === path)) this.onProofDelivered(this.orgId, path)
      }
    } catch {
      /* the app's periodic refresh checks what is still pending */
    }
  }

  // ----- one entry -----

  private async hold(entry: OutboxEntry, reason: string, generation: number, why: { code?: HoldCode; entryId?: string } = {}): Promise<Step> {
    await this.outbox.hold(entry.id, reason, generation, why)
    return { kind: 'held', entry, reason }
  }

  private async finish(entry: OutboxEntry, serverRow: Row<TableName> | null, generation: number): Promise<Step> {
    const done = await this.outbox.complete(entry.id, serverRow as Record<string, unknown> | null, generation)
    return done ? { kind: 'sent' } : { kind: 'cleared' }
  }

  private async sendEntry(entry: OutboxEntry, generation: number): Promise<Step> {
    if (entry.kind === 'upload') return this.sendUpload(entry, generation)
    return entry.kind === 'insert' ? this.sendInsert(entry, generation) : this.sendUpdate(entry, generation)
  }

  private async sendUpload(entry: OutboxEntry, generation: number): Promise<Step> {
    try {
      const upload = entry.upload
      const file = upload ? await this.outbox.uploadFile(entry.id) : null
      if (!upload || !file) return await this.hold(entry, HOLD_PHOTO_LOST_MESSAGE, generation)
      try {
        await this.remote.uploadFile(upload.bucket, upload.path, file, upload.contentType)
      } catch (err) {
        if (!isAlreadyStored(messageOf(err))) throw err
      }
      return await this.finish(entry, null, generation)
    } catch (err) {
      if (isFetchFailure(err)) return { kind: 'network' }
      return this.hold(entry, messageOf(err), generation)
    }
  }

  private async sendInsert(entry: OutboxEntry, generation: number): Promise<Step> {
    const invoiceId = entry.table === 'payments' ? entry.row?.invoice_id : null
    if (entry.table === 'payments') {
      try {
        const refusal = await this.paymentRefusal(entry, [])
        if (refusal) return await this.hold(entry, refusal.reason, generation, { code: refusal.code })
      } catch (err) {
        if (isFetchFailure(err)) return { kind: 'network' }
        return this.hold(entry, messageOf(err), generation)
      }
    }
    if (entry.table === 'invoices') {
      try {
        if (await this.billsCancelledStay(entry)) {
          // sent before the cancellation, the answer was lost: it is there
          if (await this.remote.get('invoices', entry.rowId)) return await this.alreadyThere(entry, generation)
          return await this.hold(entry, HOLD_LEASE_CANCELLED_BILL_MESSAGE, generation, { code: 'gone' })
        }
      } catch (err) {
        if (isFetchFailure(err)) return { kind: 'network' }
        return this.hold(entry, messageOf(err), generation)
      }
    }
    const step = await this.deliverInsert(entry, generation)
    if (step.kind === 'sent' && typeof invoiceId === 'string') await this.adoptInvoice(invoiceId, generation)
    return step
  }

  /** A queued bill of a stay that was cancelled meanwhile: a debt no list would show (invoices_insert_guard). */
  private async billsCancelledStay(entry: OutboxEntry): Promise<boolean> {
    const leaseId = entry.row?.lease_id
    if (typeof leaseId !== 'string') return false
    return ((await this.remote.get('leases', leaseId)) as Lease | null)?.status === 'cancelled'
  }

  /**
   * "Hold and ask": a queued payment must not land on top of what other devices did meanwhile (null = it fits).
   *  - a rent payment: the server's invoice (total_amount already has the discount in it) and its rent payments, this
   *    entry's own row left out (a repeat of a send whose answer was lost), decide. An invoice that is not on the server
   *    yet but is inserted earlier by the same action (`earlier`, the preflight) counts with the payments queued before.
   *  - any payment (rent, deposit, other): not for a stay that was cancelled meanwhile.
   *  - a payment from the deposit (method 'deposit'): the deposit the server holds for the lease, from the server's
   *    payments and expenses (same function as the screen: depositBalance), this entry's own row left out, plus the
   *    payments and refunds the same action queues before it (`earlier`).
   * `earlier` = the entries of the same action queued before this one that are not on the server yet (none at send time:
   * they were delivered, so the server's lists have them).
   */
  private async paymentRefusal(entry: OutboxEntry, earlier: readonly OutboxEntry[]): Promise<{ reason: string; code: HoldCode } | null> {
    const row = entry.row ?? {}
    const queuedRow = (e: OutboxEntry) => (e.shown ?? e.row ?? {}) as Record<string, unknown>
    const queuedInserts = (table: TableName) => earlier.filter((e) => e.kind === 'insert' && e.table === table)
    const merge = <T extends { id: string }>(onServer: T[], queued: T[]): T[] => [...new Map([...onServer, ...queued].map((r) => [r.id, r])).values()].filter((r) => r.id !== entry.rowId)

    const invoiceId = row.invoice_id
    /** the stay of the bill the payment names */
    let billLeaseId: string | null = null
    if (typeof invoiceId === 'string' && row.kind === 'rent') {
      const remoteInvoice = (await this.remote.get('invoices', invoiceId)) as Invoice | null
      const queuedInvoice = queuedInserts('invoices').find((e) => e.rowId === invoiceId)
      const invoice = remoteInvoice ?? (queuedInvoice ? (queuedRow(queuedInvoice) as unknown as Invoice) : null)
      if (!invoice || invoice.status === 'void') return { reason: HOLD_INVOICE_GONE_MESSAGE, code: 'gone' }
      billLeaseId = invoice.lease_id
      const onServer = remoteInvoice ? ((await this.remote.list('payments', { where: { invoice_id: invoiceId } as never })) as Payment[]) : []
      const queued = queuedInserts('payments').map((e) => queuedRow(e) as unknown as Payment).filter((p) => p.invoice_id === invoiceId)
      const left = outstandingFor(invoice, merge(onServer, queued))
      if (Number(row.amount ?? 0) > left) return { reason: holdOverpaidMessage(left), code: 'overpaid' }
    }

    const leaseId = row.lease_id
    // SPEC 7.38.5: a cancelled stay takes no money. A part-paid bill of it stays in force, so the bill's check above does
    // not see it; the stay is the payment's own, else its bill's.
    const stayId = typeof leaseId === 'string' ? leaseId : billLeaseId
    if (stayId !== null) {
      const stay = (await this.remote.get('leases', stayId)) as Lease | null
      if (stay?.status === 'cancelled') return { reason: row.kind === 'deposit' ? HOLD_LEASE_CANCELLED_MESSAGE : HOLD_LEASE_CANCELLED_RENT_MESSAGE, code: 'gone' }
    }
    if (row.method === 'deposit' && row.kind !== 'deposit' && typeof leaseId === 'string') {
      const queuedLease = queuedInserts('leases').find((e) => e.rowId === leaseId)
      const lease = ((await this.remote.get('leases', leaseId)) as Lease | null) ?? (queuedLease ? (queuedRow(queuedLease) as unknown as Lease) : null)
      // no lease anywhere: the server refuses the row itself
      if (!lease) return null
      const onServer = (await this.remote.list('payments', { where: { lease_id: leaseId } as never })) as Payment[]
      const expensesOnServer = (await this.remote.list('expenses', { where: { lease_id: leaseId } as never })) as Expense[]
      const queued = queuedInserts('payments').map((e) => queuedRow(e) as unknown as Payment).filter((p) => p.lease_id === leaseId)
      const queuedExpenses = queuedInserts('expenses').map((e) => queuedRow(e) as unknown as Expense).filter((x) => x.lease_id === leaseId)
      const held = depositBalance(lease, merge(onServer, queued), merge(expensesOnServer, queuedExpenses)).held
      if (Number(row.amount ?? 0) > held) return { reason: holdDepositMessage(Math.max(0, held)), code: 'deposit' }
    }
    return null
  }

  // ----- the preflight of an action -----

  /**
   * Before the first still-queued entry of an action is sent: everything of the action that can be checked without
   * writing is checked, so a later entry that would be refused cannot leave the earlier ones on the server alone (an
   * extension invoice without the extension, a tenant without the lease). Returns null when all is fine; otherwise the
   * action's first entry is held with the reason (and the entry the reason is about, when it is another one) and
   * nothing of the action is sent. A failed fetch ends the run quietly.
   */
  private async preflight(first: OutboxEntry, queue: readonly OutboxEntry[], generation: number): Promise<Step | null> {
    const group = queue.filter((e) => e.actionId === first.actionId)
    // an action of one entry that is not a lease has nothing to check ahead: its own send-time checks cover it
    if (group.length === 1 && first.table !== 'leases') return null
    try {
      const refusal = await this.preflightGroup(group)
      if (refusal) return await this.hold(first, refusal.reason, generation, { code: refusal.code, entryId: refusal.entry.id })
    } catch (err) {
      if (isFetchFailure(err)) return { kind: 'network' }
      return this.hold(first, messageOf(err), generation)
    }
    return null
  }

  private async preflightGroup(group: readonly OutboxEntry[]): Promise<{ reason: string; code: HoldCode; entry: OutboxEntry } | null> {
    const serverRows = new Map<string, Record<string, unknown> | null>()
    const serverRow = async (table: TableName, id: string) => {
      const key = `${table}:${id}`
      if (!serverRows.has(key)) serverRows.set(key, (await this.remote.get(table, id)) as Record<string, unknown> | null)
      return serverRows.get(key) ?? null
    }
    const roomLeases = new Map<string, Lease[]>()
    // each lease as the action leaves it after every entry so far (an action may change one lease twice)
    const leaseNow = new Map<string, Lease>()
    const today = todayISO()

    /** The booking rule of the database (leases_overlap_guard) on the server's current leases of the room. */
    const roomRefusal = async (before: Lease | null, after: Lease, entry: OutboxEntry) => {
      const nights = guardedNights(before, after, today)
      if (!nights) return null
      if (!roomLeases.has(after.room_id)) roomLeases.set(after.room_id, (await this.remote.list('leases', { where: { room_id: after.room_id } as never })) as Lease[])
      const other = overlappingLease(roomLeases.get(after.room_id) ?? [], after.room_id, nights.from, nights.to, after.id)
      return other ? { reason: HOLD_ROOM_MESSAGE, code: 'room' as const, entry } : null
    }

    for (const [index, entry] of group.entries()) {
      const earlier = group.slice(0, index)
      // a photo has nothing to check ahead: the payments that use it are checked below
      if (entry.kind === 'upload') continue
      if (entry.kind === 'insert') {
        if (entry.table === 'leases') {
          const lease = (entry.shown ?? entry.row) as unknown as Lease
          leaseNow.set(entry.rowId, lease)
          const refusal = await roomRefusal(null, lease, entry)
          if (refusal) return refusal
        } else if (entry.table === 'payments') {
          const refusal = await this.paymentRefusal(entry, earlier)
          if (refusal) return { ...refusal, entry }
        } else if (entry.table === 'invoices') {
          if ((await this.billsCancelledStay(entry)) && !(await serverRow('invoices', entry.rowId))) return { reason: HOLD_LEASE_CANCELLED_BILL_MESSAGE, code: 'gone', entry }
        }
        continue
      }
      const patch = entry.patch ?? {}
      let server: Record<string, unknown> | null = null
      if (entry.baseUpdatedAt !== null) {
        server = await serverRow(entry.table, entry.rowId)
        if (!server) return { reason: HOLD_MISSING_MESSAGE, code: 'missing', entry }
        // an invoice's updated_at moves when this action's own payment is delivered; the sender adopts the new one then
        const movedByOwnPayment = entry.table === 'invoices' && earlier.some((e) => e.kind === 'insert' && e.table === 'payments' && e.row?.invoice_id === entry.rowId)
        if (server.updated_at !== entry.baseUpdatedAt && !movedByOwnPayment && !alreadyApplied(patch, server)) return { reason: HOLD_CHANGED_MESSAGE, code: 'changed', entry }
      }
      if (entry.table === 'leases') {
        const queuedLease = earlier.find((e) => e.kind === 'insert' && e.table === 'leases' && e.rowId === entry.rowId)
        const before = leaseNow.get(entry.rowId) ?? ((server ?? (await serverRow('leases', entry.rowId))) as unknown as Lease | null) ?? (queuedLease ? ((queuedLease.shown ?? queuedLease.row) as unknown as Lease) : null)
        if (before) {
          const after = { ...before, ...patch } as Lease
          leaseNow.set(entry.rowId, after)
          const refusal = await roomRefusal(before, after, entry)
          if (refusal) return refusal
        }
      }
    }
    return null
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
      // a chat message is never held, so it leaves here: whatever its refusal says, the records behind it go on
      if (entry.table === 'intake_messages') {
        // an expired login is not the server refusing this message: wait for a fresh one, as without a connection
        if (isAuthFailure(message)) return { kind: 'network' }
        // the id is the device's, so a repeat means the server has it (a lost response)
        return isDuplicateKey(message, entry.table) ? this.finish(entry, null, generation) : this.refusedMessage(entry, generation)
      }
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

  /** The server refused a chat message: try again with a later run, and give it up after a few times. */
  private async refusedMessage(entry: OutboxEntry, generation: number): Promise<Step> {
    const attempts = await this.outbox.countRefusal(entry.id, generation)
    // nothing is held: a later run tries again
    if (attempts < MAX_MESSAGE_REFUSALS) return { kind: 'skipped' }
    const done = await this.outbox.complete(entry.id, null, generation)
    return done ? { kind: 'dropped' } : { kind: 'cleared' }
  }

  /** The insert was refused as a repeat: the row is the one this entry sent (a response was lost). Read it back. */
  private async alreadyThere(entry: OutboxEntry, generation: number): Promise<Step> {
    const row = await this.remote.get(entry.table, entry.rowId)
    if (!row) return this.hold(entry, HOLD_HIDDEN_MESSAGE, generation, { code: 'hidden' })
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
        if (!server) return this.hold(entry, HOLD_MISSING_MESSAGE, generation, { code: 'missing' })
        if (server.updated_at !== entry.baseUpdatedAt) {
          // another device changed the row: only a patch that is already in it (this one, whose answer was lost) is delivered
          if (!alreadyApplied(patch, server)) return this.hold(entry, HOLD_CHANGED_MESSAGE, generation, { code: 'changed' })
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

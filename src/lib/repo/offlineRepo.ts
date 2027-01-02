import type { Insert, Row, TableName, Update } from '../../types/db'
import type { MemberRole } from '../../types/db'
import { newId } from '../ids'
import { isFetchFailure } from '../networkError'
import { getServerStatus } from '../supabase'
import { queueingAllowed } from '../offline/actionGroup'
import { getMirror, type Mirror, type RefreshResult } from '../offline/mirror'
import { droppedScanUsage, insertPolicy, isStandaloneInsert, queueInsert, queueUpdate, queueUpload, updatePolicy } from '../offline/offlineWrite'
import { getOutbox, Outbox, OfflineRefusedError, overlayRow, overlayRows, type OutboxEntry } from '../offline/outbox'
import { OutboxSync, type SyncOptions } from '../offline/sync'
import { isProofFile } from './proofFiles'
import type { CancelCheckinResult, CreatedInvitation, InvitationAccess, ListOptions, RedateLeaseInput, Repo, StorageBucket } from './types'

/**
 * The rows of a queueable table get their id on the device (the feature layer leaves it to the database). Without it a
 * send whose answer was lost, repeated from the outbox, would create the row a second time.
 */
function withClientIds<T extends TableName>(table: T, rows: Insert<T>[]): Insert<T>[] {
  if (insertPolicy(table) !== 'queue') return rows
  return rows.map((row) => ((row as { id?: string }).id ? row : ({ ...row, id: newId() } as Insert<T>)))
}

/** The mirror is a convenience: when it fails (storage full, blocked) an online read must still succeed. */
function quietly(work: Promise<unknown>): void {
  work.catch(() => undefined)
}

/**
 * Mode Online with a copy of the data on the device (SPEC 7.35).
 *
 * Phase 1, reads: every successful read feeds the mirror; when the server cannot be reached the same read is answered
 * from the mirror, with the list rules of Mode Demo. Only a network failure falls back: a refused read (permission,
 * validation) is thrown as is. A write that succeeded also updates the mirror.
 *
 * Phase 2, writes: inside an offline action (actionGroup.ts) a write is queued in the outbox (and applied to the mirror at
 * once) when the outbox is not empty (order must be kept), the browser is offline, or the server write failed with a failed
 * fetch; outside one (default deny) it is refused in those cases or the network error is thrown. Only the routine
 * records may be queued (see offlineWrite.ts); anything else that would have to be queued throws OfflineRefusedError
 * before anything is stored. Every list/get shows the pending entries on top of the answer. The sender (sync.ts,
 * `startSync`) delivers the queue in order.
 */
export class OfflineRepo implements Repo {
  readonly mode = 'supabase' as const

  private readonly remote: Repo
  private readonly mirror: Mirror
  private readonly outbox: Outbox

  constructor(remote: Repo, mirror: Mirror = getMirror(), outbox?: Outbox) {
    this.remote = remote
    this.mirror = mirror
    // the device's outbox belongs to the device's mirror; a test mirror gets an outbox of its own
    this.outbox = outbox ?? (mirror === getMirror() ? getOutbox() : new Outbox(mirror))
  }

  private isOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false
  }

  /**
   * Starts the sender for this organisation (see sync.ts): at once, when the browser comes back online, right after a
   * write was queued, every 30 s while entries wait. Call it once the organisation is known; returns the stop function.
   */
  startSync(orgId: string, options: Omit<SyncOptions, 'remote' | 'mirror' | 'outbox' | 'orgId'> = {}): () => void {
    return new OutboxSync({ ...options, remote: this.remote, mirror: this.mirror, outbox: this.outbox, orgId }).start()
  }

  /** The pending entries (none when the queue cannot be read: the copy and the server answer then stand alone). */
  private async pending(): Promise<readonly OutboxEntry[]> {
    try {
      return await this.outbox.cached()
    } catch {
      return []
    }
  }

  /** The payments the device holds, for the status of an invoice with a pending payment (only read when needed). */
  private async heldPayments(entries: readonly OutboxEntry[]): Promise<Record<string, unknown>[]> {
    if (!entries.some((e) => e.table === 'payments')) return []
    try {
      return ((await this.mirror.read('payments'))?.rows ?? []) as unknown as Record<string, unknown>[]
    } catch {
      return []
    }
  }

  private async withPending<T extends TableName>(table: T, rows: Row<T>[], opts: ListOptions<Row<T>> | undefined): Promise<Row<T>[]> {
    const entries = await this.pending()
    if (entries.length === 0) return rows
    return overlayRows(entries, table, rows, opts, table === 'invoices' ? await this.heldPayments(entries) : [])
  }

  private async withPendingRow<T extends TableName>(table: T, id: string, row: Row<T> | null): Promise<Row<T> | null> {
    const entries = await this.pending()
    if (entries.length === 0) return row
    return overlayRow(entries, table, id, row, table === 'invoices' ? await this.heldPayments(entries) : [])
  }

  /** Why a write has to be queued now: no connection, or earlier records are still waiting. null = send it. */
  private async queueReason(): Promise<'offline' | 'outbox' | null> {
    if (this.isOffline()) return 'offline'
    try {
      if (!(await this.outbox.isEmpty())) return 'outbox'
    } catch {
      // An unreadable store (blocked IndexedDB, a private window) is treated as "queue empty" on purpose, and it is the
      // safe side: refusing here would shut every online write for a user whose storage merely does not work. A write
      // sent straight to the server cannot corrupt anything: if it depended on a record still waiting in the unreadable
      // queue (a payment of an invoice not sent yet) the server refuses it and the user sees the error, nothing is lost.
      // Offline the same unreadable store fails the queueing itself with an error, so nothing is silently dropped.
    }
    return null
  }

  /**
   * The one place that decides between sending and queueing. `how` = what the table/columns allow: 'queue', 'drop'
   * (scan_usage: nothing is stored) or 'refuse'. Queueing is DEFAULT-DENY: a write is queued only while an offline
   * action is running and no online-only scope is open (actionGroup.ts). Anywhere else it is refused when there is no
   * connection or records wait (OfflineRefusedError), and a failed fetch is thrown as it is, nothing queued: exactly
   * what happened before phase 2. Inside an action a failed fetch AFTER sending queues the write: the server may have
   * applied it already, and the sender recognises that by the row's id (insert) or its updated_at (update).
   * `standalone` (chat messages, see isStandaloneInsert) may be queued without an action.
   */
  private async write<R>(how: 'queue' | 'drop' | 'refuse', queue: () => Promise<R>, drop: () => R, send: () => Promise<R>, standalone = false): Promise<R> {
    const mayQueue = how === 'queue' && (standalone || queueingAllowed())
    const reason = await this.queueReason()
    if (reason) {
      if (how === 'drop') return drop()
      if (!mayQueue) throw new OfflineRefusedError(reason)
      return queue()
    }
    try {
      return await send()
    } catch (err) {
      if (!isFetchFailure(err)) throw err
      if (how === 'drop') return drop()
      if (!mayQueue) throw err
      return queue()
    }
  }

  /**
   * Throws OfflineRefusedError when an action that cannot be queued must not start now (requireOnline.ts): offline, or
   * earlier records waiting, or the last request to the server got no answer (a first write that failed its fetch
   * would be queued while the refused step after it could not be: the action would end half-way).
   */
  async assertOnline(): Promise<void> {
    const reason = await this.queueReason()
    if (reason) throw new OfflineRefusedError(reason)
    if (getServerStatus() !== 'ok') throw new OfflineRefusedError('offline')
  }

  /** The server's own row, without the pending records on top (for the "Tetap kirim perubahan saya" confirmation). */
  serverRow<T extends TableName>(table: T, id: string): Promise<Row<T> | null> {
    return this.remote.get(table, id)
  }

  /** Online-only actions (delete, RPCs, files): refused offline and while earlier records wait. */
  private async onlineOnly<R>(send: () => Promise<R>): Promise<R> {
    const reason = await this.queueReason()
    if (reason) throw new OfflineRefusedError(reason)
    return send()
  }

  async list<T extends TableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[]> {
    return this.withPending(table, await this.readList(table, opts), opts)
  }

  private async readList<T extends TableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[]> {
    if (this.isOffline()) {
      const rows = await this.fromMirror(() => this.mirror.list(table, opts))
      if (rows) return rows
    }
    // taken before the request goes out: a clear or a local write meanwhile makes the answer out of date
    const token = this.mirror.begin(table)
    try {
      const rows = await this.remote.list(table, opts)
      quietly(this.mirror.applyList(table, opts, rows, token))
      return rows
    } catch (err) {
      // strict: only an error that looks like a failed fetch is answered from the copy, whatever navigator.onLine says
      if (!isFetchFailure(err)) throw err
      const rows = await this.fromMirror(() => this.mirror.list(table, opts))
      if (rows) return rows
      throw err
    }
  }

  async get<T extends TableName>(table: T, id: string): Promise<Row<T> | null> {
    return this.withPendingRow(table, id, await this.readRow(table, id))
  }

  private async readRow<T extends TableName>(table: T, id: string): Promise<Row<T> | null> {
    if (this.isOffline()) {
      const hit = await this.fromMirror(() => this.mirror.get(table, id))
      if (hit) return hit.row
    }
    const token = this.mirror.begin(table)
    try {
      const row = await this.remote.get(table, id)
      quietly(this.mirror.applyGet(table, id, row, token))
      return row
    } catch (err) {
      if (!isFetchFailure(err)) throw err
      const hit = await this.fromMirror(() => this.mirror.get(table, id))
      if (hit) return hit.row
      throw err
    }
  }

  /** null when the mirror never held the table or cannot be read: the caller then goes on to the server / rethrows. */
  private async fromMirror<R>(read: () => Promise<R | null>): Promise<R | null> {
    try {
      return await read()
    } catch {
      return null
    }
  }

  /** Reads every table of the organisation from the server into the mirror. Never throws. */
  async refreshAll(orgId: string): Promise<RefreshResult> {
    try {
      return await this.mirror.refreshAll(orgId, this.remote)
    } catch {
      return { ok: false, failed: [] }
    }
  }

  async insert<T extends TableName>(table: T, input: Insert<T>): Promise<Row<T>> {
    const generation = this.mirror.generation
    // the row's id is made here, before the first send: a send whose answer is lost is then recognised by its id
    const [row] = withClientIds(table, [input])
    return this.write(
      insertPolicy(table),
      async () => (await queueInsert(this.outbox, table, [row], generation))[0],
      () => droppedScanUsage([row as unknown as Insert<'scan_usage'>])[0] as unknown as Row<T>,
      async () => {
        const created = await this.remote.insert(table, row)
        quietly(this.mirror.upsert(table, [created], generation))
        return created
      },
      isStandaloneInsert(table),
    )
  }

  async insertMany<T extends TableName>(table: T, input: Insert<T>[]): Promise<Row<T>[]> {
    const generation = this.mirror.generation
    const rows = withClientIds(table, input)
    return this.write(
      insertPolicy(table),
      () => queueInsert(this.outbox, table, rows, generation),
      () => droppedScanUsage(rows as unknown as Insert<'scan_usage'>[]) as unknown as Row<T>[],
      async () => {
        const created = await this.remote.insertMany(table, rows)
        quietly(this.mirror.upsert(table, created, generation))
        return created
      },
      isStandaloneInsert(table),
    )
  }

  async update<T extends TableName>(table: T, id: string, patch: Update<T>, orgId?: string): Promise<Row<T>> {
    const generation = this.mirror.generation
    const policy = updatePolicy(table, patch as Record<string, unknown>)
    // a repeated derived status ('mirror') is applied to the copy alone: the server derives it itself. Sent online as before.
    return this.write(
      policy === 'refuse' ? 'refuse' : 'queue',
      () => queueUpdate(this.outbox, table, id, patch, orgId, generation),
      () => undefined as never,
      async () => {
        const updated = await this.remote.update(table, id, patch, orgId)
        quietly(this.mirror.upsert(table, [updated], generation))
        return updated
      },
    )
  }

  remove<T extends TableName>(table: T, id: string, orgId?: string): Promise<void> {
    const generation = this.mirror.generation
    return this.onlineOnly(async () => {
      await this.remote.remove(table, id, orgId)
      quietly(this.mirror.removeRow(table, id, generation))
    })
  }

  ensureMembership(user: { id: string; email: string | null }): Promise<string> {
    return this.remote.ensureMembership(user)
  }
  joinWithCode(code: string): Promise<string> {
    return this.remote.joinWithCode(code)
  }
  /**
   * A proof photo (SPEC 7.36) made inside an offline action is queued like its payment when it cannot go now; the answer
   * is the path it will have. Every other file needs the server.
   */
  uploadFile(bucket: StorageBucket, path: string, file: Blob, contentType?: string): Promise<string | null> {
    if (!isProofFile(bucket, path)) return this.onlineOnly(() => this.remote.uploadFile(bucket, path, file, contentType))
    const generation = this.mirror.generation
    const type = contentType ?? file.type
    return this.write<string | null>(
      'queue',
      async () => {
        await queueUpload(this.outbox, { bucket, path, contentType: type }, file, generation)
        return path
      },
      () => path,
      () => this.remote.uploadFile(bucket, path, file, type),
    )
  }

  /** See Outbox.settleUpload. An unreadable queue holds nothing that could be settled. */
  async settleUpload(path: string): Promise<'queued' | 'clear'> {
    try {
      return await this.outbox.settleUpload(path)
    } catch {
      return 'clear'
    }
  }

  /** The proof photos whose payment (or upload) is still only on this device. */
  async queuedProofPaths(): Promise<ReadonlySet<string>> {
    const paths = new Set<string>()
    for (const entry of await this.pending()) {
      const path = entry.kind === 'upload' ? entry.rowId : entry.row?.proof_path
      if (typeof path === 'string') paths.add(path)
    }
    return paths
  }
  getFileUrl(bucket: StorageBucket, path: string | null | undefined): Promise<string | null> {
    return this.remote.getFileUrl(bucket, path)
  }
  removeFile(bucket: StorageBucket, path: string): Promise<void> {
    return this.onlineOnly(() => this.remote.removeFile(bucket, path))
  }
  createInvitation(orgId: string, role: 'admin' | 'staff', label: string | null, access?: InvitationAccess): Promise<CreatedInvitation> {
    return this.onlineOnly(() => this.remote.createInvitation(orgId, role, label, access))
  }
  setMemberRole(orgId: string, userId: string, role: MemberRole): Promise<void> {
    return this.onlineOnly(() => this.remote.setMemberRole(orgId, userId, role))
  }
  setMemberInputOnly(orgId: string, userId: string, inputOnly: boolean): Promise<void> {
    return this.onlineOnly(() => this.remote.setMemberInputOnly(orgId, userId, inputOnly))
  }
  setMemberCanCorrect(orgId: string, userId: string, value: boolean): Promise<void> {
    return this.onlineOnly(() => this.remote.setMemberCanCorrect(orgId, userId, value))
  }
  setMemberProperty(orgId: string, userId: string, propertyId: string | null): Promise<void> {
    return this.onlineOnly(() => this.remote.setMemberProperty(orgId, userId, propertyId))
  }
  removeMember(orgId: string, userId: string): Promise<void> {
    return this.onlineOnly(() => this.remote.removeMember(orgId, userId))
  }
  redateLease(input: RedateLeaseInput, orgId?: string): Promise<void> {
    return this.onlineOnly(() => this.remote.redateLease(input, orgId))
  }
  reviseCheckout(leaseId: string, expectedCheckout: string, newCheckout: string, orgId?: string): Promise<void> {
    return this.onlineOnly(() => this.remote.reviseCheckout(leaseId, expectedCheckout, newCheckout, orgId))
  }

  cancelMistakenCheckin(leaseId: string, expectedStart: string, orgId?: string): Promise<CancelCheckinResult> {
    return this.onlineOnly(() => this.remote.cancelMistakenCheckin(leaseId, expectedStart, orgId))
  }
}

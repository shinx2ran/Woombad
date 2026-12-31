import type { OrgTableName, Row, TableName } from '../../types/db'
import { TABLE_NAMES } from '../../types/db'
import { isNetworkError } from '../networkError'
import { applyListOptions } from '../repo/listOptions'
import type { ListOptions, Repo } from '../repo/types'
import { crossTabLock, type LockRunner } from './crossTab'
import { getKvStore, type KvStore } from './kvStore'

/** One table as held on the device: the rows by id, and when they were last confirmed by the server. */
interface TableCopy {
  rows: Record<string, Record<string, unknown>>
  syncedAt: string
  /**
   * A list has answered for this table. A table only filled by single reads and writes holds some rows, not the
   * table: a list offline must not be answered from it.
   */
  listed: boolean
}

interface FullSyncRecord {
  orgId: string
  at: string
}

export const tableKey = (table: TableName) => `rows:${table}`
const FULL_SYNC_KEY = 'meta:fullSync'

/** Large, growing and not needed offline (SPEC 7.35.1): never copied, never answered from the device. */
export const UNMIRRORED_TABLES: readonly TableName[] = ['audit_log', 'scan_usage']

export function isMirrored(table: TableName): boolean {
  return !UNMIRRORED_TABLES.includes(table)
}

/** Tables a member lists in full on a refresh: every mirrored table of the organisation (not `organizations`). */
export const ORG_TABLES: OrgTableName[] = TABLE_NAMES.filter((t): t is OrgTableName => t !== 'organizations' && isMirrored(t))

/** The rows of one table by id, as held on the device. */
export type RowMap = Record<string, Record<string, unknown>>

/**
 * What one uninterrupted step of the mirror can do (Mirror.exclusive): raw access to the table copies and to the
 * small values kept next to them. Used by the offline outbox (SPEC 7.35 phase 2), whose writes must change the
 * queue and the rows together, with no window where only one of them exists.
 */
export interface MirrorStep {
  /** the device generation this step runs in */
  generation: number
  /** a copy of the rows held for `table` ({} when none) */
  rows(table: TableName): Promise<RowMap>
  /**
   * Replaces the rows held for `table`. `confirmed` marks them as just read from the server (updates the table's
   * synced-at time); the listed flag is never changed here.
   */
  put(table: TableName, rows: RowMap, options?: { confirmed?: boolean }): Promise<void>
  getKey<T>(key: string): Promise<T | undefined>
  setKey(key: string, value: unknown): Promise<void>
  delKey(key: string): Promise<void>
}

/**
 * Run inside the same step right after a server answer was written to `table` (list, get, refresh): lets the outbox
 * put its pending rows back on top, so a refresh never erases what has not been sent yet.
 */
export type ReapplyHook = (table: TableName, step: MirrorStep) => Promise<void>

/**
 * Taken when a request STARTS: the device generation (bumped by every clear) and the table's local-write count. A
 * result whose token is out of date by the time it would be written is dropped, so a late answer cannot bring back
 * data of a previous user or overwrite a row a later write already changed.
 */
export interface ReadToken {
  generation: number
  writes: number
}

export interface RefreshResult {
  /** a full pass completed and was recorded as the last full sync */
  ok: boolean
  /** tables that could not be read (permission or other non-network error); the rest were still refreshed */
  failed: OrgTableName[]
}

/**
 * Whether a list answers for the whole table (of one organisation): no filter besides the organisation, no date
 * bounds, no limit. Only such an answer may replace what the device holds; a filtered one only adds or updates rows.
 */
function listScope(opts: ListOptions<never> | undefined): { full: boolean; orgId: string | null } {
  const where = Object.entries((opts?.where ?? {}) as Record<string, unknown>).filter(([, v]) => v !== undefined)
  const bounded = [opts?.gte, opts?.lte].some((b) => Object.values(b ?? {}).some((v) => v != null))
  if (bounded || opts?.limit) return { full: false, orgId: null }
  if (where.length === 0) return { full: true, orgId: null }
  if (where.length === 1 && where[0][0] === 'org_id' && typeof where[0][1] === 'string') return { full: true, orgId: where[0][1] }
  return { full: false, orgId: null }
}

/**
 * The device's copy of the data the member last read (SPEC 7.35): per table the rows by id plus a synced-at time,
 * kept in a KvStore. Rows carry their own org_id, so a list scoped to an organisation replaces that organisation's
 * rows only. Every call runs one after the other (read-modify-write on a table must not interleave), in this tab and,
 * through the cross-tab lock, across the tabs of the browser; a failing store rejects here: callers on an online read
 * path catch and carry on.
 */
export class Mirror {
  private queue: Promise<unknown> = Promise.resolve()
  private generationCount = 0
  private readonly writeCounts = new Map<TableName, number>()

  private readonly fixedStore: KvStore | undefined
  private readonly now: () => Date
  private readonly lock: LockRunner
  private reapplyHook: ReapplyHook | null = null
  private readonly clearListeners = new Set<() => void>()

  /** Without a store the device's shared one is used, looked up at each call (so tests can swap it). */
  constructor(store?: KvStore, now: () => Date = () => new Date(), lock: LockRunner = crossTabLock) {
    this.fixedStore = store
    this.now = now
    this.lock = lock
  }

  private get store(): KvStore {
    return this.fixedStore ?? getKvStore()
  }

  /** Counts every clear. Capture it when a request starts and pass it on with the result. */
  get generation(): number {
    return this.generationCount
  }

  /** The token for a read of `table` that is about to be sent. */
  begin(table: TableName): ReadToken {
    return { generation: this.generationCount, writes: this.writeCounts.get(table) ?? 0 }
  }

  private isStale(table: TableName, token: ReadToken | undefined): boolean {
    if (!token) return false
    return token.generation !== this.generationCount || token.writes !== (this.writeCounts.get(table) ?? 0)
  }

  /** The outbox registers itself here (OfflineRepo does it at construction). */
  setReapplyHook(hook: ReapplyHook | null): void {
    this.reapplyHook = hook
  }

  /** Called at once whenever the device is cleared (sign-out, another user). Returns the function that stops it. */
  onClear(listener: () => void): () => void {
    this.clearListeners.add(listener)
    return () => this.clearListeners.delete(listener)
  }

  private bumpGeneration(): void {
    this.generationCount++
    for (const listener of [...this.clearListeners]) {
      try {
        listener()
      } catch {
        /* a listener must not block the clear */
      }
    }
  }

  private makeStep(bump: boolean): MirrorStep {
    return {
      generation: this.generationCount,
      rows: async (table) => {
        if (!isMirrored(table)) return {}
        return { ...((await this.load(table))?.rows ?? {}) }
      },
      put: async (table, rows, options) => {
        if (!isMirrored(table)) return
        if (bump) this.writeCounts.set(table, (this.writeCounts.get(table) ?? 0) + 1)
        const current = await this.load(table)
        const syncedAt = options?.confirmed || !current ? this.now().toISOString() : current.syncedAt
        await this.store.set(tableKey(table), { rows, syncedAt, listed: current?.listed ?? false } satisfies TableCopy)
      },
      getKey: <T>(key: string) => this.store.get<T>(key),
      setKey: (key, value) => this.store.set(key, value),
      delKey: (key) => this.store.del(key),
    }
  }

  /**
   * Runs `fn` as ONE step of the serial queue, after everything queued before it and before anything queued after.
   * With `generation` (captured when the request started), a step that finds the device cleared since does not run
   * and the result is undefined. Local writes through the step count as local writes of the table (see upsert).
   */
  exclusive<T>(fn: (step: MirrorStep) => Promise<T>, generation?: number): Promise<T | undefined> {
    return this.enqueue(async () => {
      if (generation !== undefined && generation !== this.generationCount) return undefined
      return fn(this.makeStep(true))
    })
  }

  /** After a server answer was written: the outbox puts its pending rows back on top (never fails the answer). */
  private async afterServerWrite(table: TableName): Promise<void> {
    if (!this.reapplyHook) return
    try {
      await this.reapplyHook(table, this.makeStep(false))
    } catch {
      /* the pending rows come back with the next read */
    }
  }

  /**
   * Every step runs after the steps queued before it in this tab AND while holding the cross-tab lock, so that a step
   * of another tab cannot read the same queue meanwhile and write it back over this step's change (SPEC 7.35.4). A
   * step reads what it needs from the store inside the lock, never from a copy the tab kept earlier.
   */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const locked = () => this.lock(fn)
    const run = this.queue.then(locked, locked)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async load(table: TableName): Promise<TableCopy | undefined> {
    return this.store.get<TableCopy>(tableKey(table))
  }

  /** What a successful list returned: replaces the table's rows when the list was unfiltered, else upserts them. */
  applyList<T extends TableName>(table: T, opts: ListOptions<Row<T>> | undefined, rows: Row<T>[], token?: ReadToken): Promise<void> {
    if (!isMirrored(table)) return Promise.resolve()
    const scope = listScope(opts as ListOptions<never> | undefined)
    return this.enqueue(async () => {
      if (this.isStale(table, token)) return
      if (scope.full) await this.replaceUnlocked(table, scope.orgId, rows)
      else await this.upsertUnlocked(table, rows, await this.load(table))
    })
  }

  /** Lists every row of a table (of one organisation when `orgId` is given): the answer replaces what is held. */
  replaceTable<T extends TableName>(table: T, orgId: string | null, rows: Row<T>[], token?: ReadToken): Promise<void> {
    if (!isMirrored(table)) return Promise.resolve()
    return this.enqueue(async () => {
      if (this.isStale(table, token)) return
      await this.replaceUnlocked(table, orgId, rows)
    })
  }

  private async replaceUnlocked(table: TableName, orgId: string | null, rows: unknown[]): Promise<void> {
    const kept: TableCopy['rows'] = {}
    if (orgId !== null) {
      const current = await this.load(table)
      for (const [id, row] of Object.entries(current?.rows ?? {})) if (row.org_id !== orgId) kept[id] = row
    }
    for (const row of rows as Record<string, unknown>[]) kept[String(row.id)] = row
    await this.store.set(tableKey(table), { rows: kept, syncedAt: this.now().toISOString(), listed: true } satisfies TableCopy)
    await this.afterServerWrite(table)
  }

  /**
   * A write that succeeded on the server (insert, update): the rows are added or updated by id. Counts as a local
   * write of the table, so a list requested before it cannot overwrite these rows when it arrives. `generation` is
   * the one captured before the write was sent: after a clear the rows are dropped.
   */
  upsert<T extends TableName>(table: T, rows: Row<T>[], generation?: number): Promise<void> {
    if (!isMirrored(table)) return Promise.resolve()
    this.writeCounts.set(table, (this.writeCounts.get(table) ?? 0) + 1)
    return this.enqueue(async () => {
      if (generation !== undefined && generation !== this.generationCount) return
      await this.upsertUnlocked(table, rows, await this.load(table))
    })
  }

  /** Adds rows by id; a table gets `listed` only from a full list (replaceUnlocked), never from rows added here. */
  private async upsertUnlocked(table: TableName, rows: unknown[], current: TableCopy | undefined): Promise<void> {
    const next: TableCopy = { rows: { ...(current?.rows ?? {}) }, syncedAt: this.now().toISOString(), listed: current?.listed ?? false }
    for (const row of rows as Record<string, unknown>[]) next.rows[String(row.id)] = row
    await this.store.set(tableKey(table), next)
    await this.afterServerWrite(table)
  }

  /** A successful get: the row is stored, or removed when the server says it does not exist (null). */
  applyGet<T extends TableName>(table: T, id: string, row: Row<T> | null, token?: ReadToken): Promise<void> {
    if (!isMirrored(table)) return Promise.resolve()
    return this.enqueue(async () => {
      if (this.isStale(table, token)) return
      if (row) await this.upsertUnlocked(table, [row], await this.load(table))
      else await this.removeUnlocked(table, id)
    })
  }

  /** A delete that succeeded on the server. Counts as a local write of the table (see upsert). */
  removeRow(table: TableName, id: string, generation?: number): Promise<void> {
    if (!isMirrored(table)) return Promise.resolve()
    this.writeCounts.set(table, (this.writeCounts.get(table) ?? 0) + 1)
    return this.enqueue(async () => {
      if (generation !== undefined && generation !== this.generationCount) return
      await this.removeUnlocked(table, id)
    })
  }

  private async removeUnlocked(table: TableName, id: string): Promise<void> {
    const current = await this.load(table)
    if (!current || !(id in current.rows)) return
    const rows = { ...current.rows }
    delete rows[id]
    await this.store.set(tableKey(table), { rows, syncedAt: this.now().toISOString(), listed: current.listed } satisfies TableCopy)
    await this.afterServerWrite(table)
  }

  /** The held rows of a table, or null when the device never held that table. */
  read<T extends TableName>(table: T): Promise<{ rows: Row<T>[]; syncedAt: string; listed: boolean } | null> {
    if (!isMirrored(table)) return Promise.resolve(null)
    return this.enqueue(async () => {
      const copy = await this.load(table)
      return copy ? { rows: Object.values(copy.rows) as unknown as Row<T>[], syncedAt: copy.syncedAt, listed: copy.listed } : null
    })
  }

  /** A list answered from the device with the same rules as the server (Mode Demo's): null if no list ever filled the table. */
  async list<T extends TableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[] | null> {
    const copy = await this.read(table)
    // same secondary order as the server (id ascending), so ties come out the same offline
    return copy?.listed ? applyListOptions(copy.rows, opts, { tiebreakById: true }) : null
  }

  /**
   * The held row. `{ row: null }` (a real "not found") only when a full list covered the table; for a table that was
   * never listed a missing row is unknown, so null is returned and the caller rethrows the network error.
   */
  async get<T extends TableName>(table: T, id: string): Promise<{ row: Row<T> } | { row: null } | null> {
    const copy = await this.read(table)
    if (!copy) return null
    const row = (copy.rows as unknown as { id: string }[]).find((r) => r.id === id) as unknown as Row<T> | undefined
    if (row) return { row }
    return copy.listed ? { row: null } : null
  }

  /** When every table was last read in full (this device), and for which organisation. */
  lastFullSync(): Promise<FullSyncRecord | null> {
    return this.enqueue(async () => (await this.store.get<FullSyncRecord>(FULL_SYNC_KEY)) ?? null)
  }

  /**
   * Lists every table of the organisation in full from the server and replaces the device's copy. A table the member
   * cannot read is skipped; a network failure stops the pass (the rest would fail the same way). Returns without
   * recording a sync when the first table (the member's own row) is empty: a request sent without a valid sign-in
   * is answered with nothing, and that must not wipe the copy.
   */
  async refreshAll(orgId: string, remote: Repo): Promise<RefreshResult> {
    const failed: OrgTableName[] = []
    // a clear (sign-out, another user) during the pass ends it: nothing more may be written
    const generation = this.generationCount
    const tokenFor = (table: TableName): ReadToken => ({ generation, writes: this.begin(table).writes })
    try {
      const token = tokenFor('organization_members')
      const members = await remote.list('organization_members', { where: { org_id: orgId } })
      if (members.length === 0) return { ok: false, failed }
      await this.replaceTable('organization_members', orgId, members, token)
    } catch {
      return { ok: false, failed: ['organization_members'] }
    }
    for (const table of ORG_TABLES) {
      if (table === 'organization_members') continue
      if (this.generationCount !== generation) return { ok: false, failed }
      try {
        const token = tokenFor(table)
        const rows = await remote.list(table, { where: { org_id: orgId } as never })
        await this.replaceTable(table, orgId, rows, token)
      } catch (err) {
        if (isNetworkError(err)) return { ok: false, failed }
        failed.push(table)
      }
    }
    if (this.generationCount !== generation) return { ok: false, failed }
    try {
      const token = tokenFor('organizations')
      await this.applyGet('organizations', orgId, await remote.get('organizations', orgId), token)
    } catch (err) {
      if (isNetworkError(err)) return { ok: false, failed }
    }
    await this.enqueue(async () => {
      if (this.generationCount !== generation) return
      await this.store.set(FULL_SYNC_KEY, { orgId, at: this.now().toISOString() } satisfies FullSyncRecord)
    })
    return { ok: this.generationCount === generation, failed }
  }

  /**
   * Small values kept next to the tables (the user id, a user's membership). Same rules as the rows: a write
   * carries the generation captured when its request started and is dropped after a clear.
   */
  getMeta<T>(key: string): Promise<T | undefined> {
    return this.enqueue(() => this.store.get<T>(key))
  }

  setMeta(key: string, value: unknown, generation?: number): Promise<void> {
    return this.enqueue(async () => {
      if (generation !== undefined && generation !== this.generationCount) return
      await this.store.set(key, value)
    })
  }

  delMeta(key: string): Promise<void> {
    return this.enqueue(() => this.store.del(key))
  }

  /**
   * Sets the user id kept on the device; when it differs from a previous one, everything of the previous user is
   * cleared first (inside the same queue, so no earlier write can land after it).
   */
  adoptUser(userId: string, key: string): Promise<void> {
    return this.enqueue(async () => {
      const previous = await this.store.get<string>(key)
      if (previous === userId) return
      if (previous !== undefined) {
        this.bumpGeneration()
        await this.store.clear()
      }
      await this.store.set(key, userId)
    })
  }

  /**
   * Clears the device like clear(), but only when `canClear` (asked inside the same step) says so. The step that
   * decides is the step that clears, so nothing can be queued between the check and the clear.
   */
  clearIf(canClear: (step: MirrorStep) => Promise<boolean>): Promise<boolean> {
    return this.enqueue(async () => {
      if (!(await canClear(this.makeStep(false)))) return false
      this.bumpGeneration()
      await this.store.clear()
      return true
    })
  }

  /** Sign-out or another user: nothing of the previous member's data stays on the device. */
  clear(): Promise<void> {
    // bumped at once: every request started before this call has an out-of-date token from here on
    this.bumpGeneration()
    return this.enqueue(() => this.store.clear())
  }
}

let shared: Mirror | null = null

/** The device's mirror (one per page). */
export function getMirror(): Mirror {
  shared ??= new Mirror()
  return shared
}

/** Test helper. */
export function setMirrorForTests(mirror: Mirror | null): void {
  shared = mirror
}

import type { OrgTableName, Row, TableName } from '../../types/db'
import { TABLE_NAMES } from '../../types/db'
import { isNetworkError } from '../networkError'
import { applyListOptions } from '../repo/listOptions'
import type { ListOptions, Repo } from '../repo/types'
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

const tableKey = (table: TableName) => `rows:${table}`
const FULL_SYNC_KEY = 'meta:fullSync'

/** Tables a member lists in full on a refresh: every table of the organisation (everything but `organizations`). */
export const ORG_TABLES: OrgTableName[] = TABLE_NAMES.filter((t): t is OrgTableName => t !== 'organizations')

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
 * rows only. Every call runs one after the other (read-modify-write on a table must not interleave), and a failing
 * store rejects here: callers on an online read path catch and carry on.
 */
export class Mirror {
  private queue: Promise<unknown> = Promise.resolve()

  private readonly store: KvStore
  private readonly now: () => Date

  constructor(store: KvStore = getKvStore(), now: () => Date = () => new Date()) {
    this.store = store
    this.now = now
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async load(table: TableName): Promise<TableCopy | undefined> {
    return this.store.get<TableCopy>(tableKey(table))
  }

  /** What a successful list returned: replaces the table's rows when the list was unfiltered, else upserts them. */
  applyList<T extends TableName>(table: T, opts: ListOptions<Row<T>> | undefined, rows: Row<T>[]): Promise<void> {
    const scope = listScope(opts as ListOptions<never> | undefined)
    return this.enqueue(async () => {
      const current = scope.full ? undefined : await this.load(table)
      if (scope.full) await this.replaceUnlocked(table, scope.orgId, rows)
      else await this.upsertUnlocked(table, rows, current, true)
    })
  }

  /** Lists every row of a table (of one organisation when `orgId` is given): the answer replaces what is held. */
  replaceTable<T extends TableName>(table: T, orgId: string | null, rows: Row<T>[]): Promise<void> {
    return this.enqueue(() => this.replaceUnlocked(table, orgId, rows))
  }

  private async replaceUnlocked(table: TableName, orgId: string | null, rows: unknown[]): Promise<void> {
    const kept: TableCopy['rows'] = {}
    if (orgId !== null) {
      const current = await this.load(table)
      for (const [id, row] of Object.entries(current?.rows ?? {})) if (row.org_id !== orgId) kept[id] = row
    }
    for (const row of rows as Record<string, unknown>[]) kept[String(row.id)] = row
    await this.store.set(tableKey(table), { rows: kept, syncedAt: this.now().toISOString(), listed: true } satisfies TableCopy)
  }

  /** Rows the server returned for a filtered list, or after a write: added or updated by id, nothing dropped. */
  upsert<T extends TableName>(table: T, rows: Row<T>[]): Promise<void> {
    return this.enqueue(async () => this.upsertUnlocked(table, rows, await this.load(table), false))
  }

  private async upsertUnlocked(table: TableName, rows: unknown[], current: TableCopy | undefined, fromList: boolean): Promise<void> {
    const next: TableCopy = { rows: { ...(current?.rows ?? {}) }, syncedAt: this.now().toISOString(), listed: fromList || (current?.listed ?? false) }
    for (const row of rows as Record<string, unknown>[]) next.rows[String(row.id)] = row
    await this.store.set(tableKey(table), next)
  }

  /** A successful get: the row is stored, or removed when the server says it does not exist (null). */
  applyGet<T extends TableName>(table: T, id: string, row: Row<T> | null): Promise<void> {
    return row ? this.upsert(table, [row]) : this.removeRow(table, id)
  }

  removeRow(table: TableName, id: string): Promise<void> {
    return this.enqueue(async () => {
      const current = await this.load(table)
      if (!current || !(id in current.rows)) return
      const rows = { ...current.rows }
      delete rows[id]
      await this.store.set(tableKey(table), { rows, syncedAt: this.now().toISOString(), listed: current.listed } satisfies TableCopy)
    })
  }

  /** The held rows of a table, or null when the device never held that table. */
  read<T extends TableName>(table: T): Promise<{ rows: Row<T>[]; syncedAt: string; listed: boolean } | null> {
    return this.enqueue(async () => {
      const copy = await this.load(table)
      return copy ? { rows: Object.values(copy.rows) as unknown as Row<T>[], syncedAt: copy.syncedAt, listed: copy.listed } : null
    })
  }

  /** A list answered from the device with the same rules as the server (Mode Demo's): null if no list ever filled the table. */
  async list<T extends TableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[] | null> {
    const copy = await this.read(table)
    return copy?.listed ? applyListOptions(copy.rows, opts) : null
  }

  async get<T extends TableName>(table: T, id: string): Promise<{ row: Row<T> | null } | null> {
    const copy = await this.read(table)
    if (!copy) return null
    return { row: ((copy.rows as unknown as { id: string }[]).find((r) => r.id === id) as unknown as Row<T>) ?? null }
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
    try {
      const members = await remote.list('organization_members', { where: { org_id: orgId } })
      if (members.length === 0) return { ok: false, failed }
      await this.replaceTable('organization_members', orgId, members)
    } catch {
      return { ok: false, failed: ['organization_members'] }
    }
    for (const table of ORG_TABLES) {
      if (table === 'organization_members') continue
      try {
        const rows = await remote.list(table, { where: { org_id: orgId } as never })
        await this.replaceTable(table, orgId, rows)
      } catch (err) {
        if (isNetworkError(err)) return { ok: false, failed }
        failed.push(table)
      }
    }
    try {
      await this.applyGet('organizations', orgId, await remote.get('organizations', orgId))
    } catch (err) {
      if (isNetworkError(err)) return { ok: false, failed }
    }
    await this.enqueue(() => this.store.set(FULL_SYNC_KEY, { orgId, at: this.now().toISOString() } satisfies FullSyncRecord))
    return { ok: true, failed }
  }

  /** Sign-out or another user: nothing of the previous member's data stays on the device. */
  clear(): Promise<void> {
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

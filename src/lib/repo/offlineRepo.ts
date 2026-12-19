import type { Insert, Row, TableName, Update } from '../../types/db'
import type { MemberRole } from '../../types/db'
import { isFetchFailure } from '../networkError'
import { getMirror, type Mirror, type RefreshResult } from '../offline/mirror'
import type { CreatedInvitation, ListOptions, RedateLeaseInput, Repo, StorageBucket } from './types'

/** The mirror is a convenience: when it fails (storage full, blocked) an online read must still succeed. */
function quietly(work: Promise<unknown>): void {
  work.catch(() => undefined)
}

/**
 * Mode Online reads with a copy on the device (SPEC 7.35, phase 1). Every successful read feeds the mirror; when
 * the server cannot be reached the same read is answered from the mirror, with the list rules of Mode Demo. Only a
 * network failure falls back: a refused read (permission, validation) is thrown as is. Writes, RPCs and files go
 * straight to the server and fail offline exactly as before; a write that succeeded also updates the mirror, so a
 * deleted or changed row does not come back from the copy.
 */
export class OfflineRepo implements Repo {
  readonly mode = 'supabase' as const

  private readonly remote: Repo
  private readonly mirror: Mirror

  constructor(remote: Repo, mirror: Mirror = getMirror()) {
    this.remote = remote
    this.mirror = mirror
  }

  private isOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false
  }

  async list<T extends TableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[]> {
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

  async insert<T extends TableName>(table: T, row: Insert<T>): Promise<Row<T>> {
    const generation = this.mirror.generation
    const created = await this.remote.insert(table, row)
    quietly(this.mirror.upsert(table, [created], generation))
    return created
  }

  async insertMany<T extends TableName>(table: T, rows: Insert<T>[]): Promise<Row<T>[]> {
    const generation = this.mirror.generation
    const created = await this.remote.insertMany(table, rows)
    quietly(this.mirror.upsert(table, created, generation))
    return created
  }

  async update<T extends TableName>(table: T, id: string, patch: Update<T>, orgId?: string): Promise<Row<T>> {
    const generation = this.mirror.generation
    const updated = await this.remote.update(table, id, patch, orgId)
    quietly(this.mirror.upsert(table, [updated], generation))
    return updated
  }

  async remove<T extends TableName>(table: T, id: string, orgId?: string): Promise<void> {
    const generation = this.mirror.generation
    await this.remote.remove(table, id, orgId)
    quietly(this.mirror.removeRow(table, id, generation))
  }

  ensureMembership(user: { id: string; email: string | null }): Promise<string> {
    return this.remote.ensureMembership(user)
  }
  joinWithCode(code: string): Promise<string> {
    return this.remote.joinWithCode(code)
  }
  uploadFile(bucket: StorageBucket, path: string, file: Blob, contentType?: string): Promise<string | null> {
    return this.remote.uploadFile(bucket, path, file, contentType)
  }
  getFileUrl(bucket: StorageBucket, path: string | null | undefined): Promise<string | null> {
    return this.remote.getFileUrl(bucket, path)
  }
  removeFile(bucket: StorageBucket, path: string): Promise<void> {
    return this.remote.removeFile(bucket, path)
  }
  createInvitation(orgId: string, role: 'admin' | 'staff', label: string | null): Promise<CreatedInvitation> {
    return this.remote.createInvitation(orgId, role, label)
  }
  setMemberRole(orgId: string, userId: string, role: MemberRole): Promise<void> {
    return this.remote.setMemberRole(orgId, userId, role)
  }
  removeMember(orgId: string, userId: string): Promise<void> {
    return this.remote.removeMember(orgId, userId)
  }
  redateLease(input: RedateLeaseInput, orgId?: string): Promise<void> {
    return this.remote.redateLease(input, orgId)
  }
}

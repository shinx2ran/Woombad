/**
 * Writes made without a connection (SPEC 7.35, phase 2): what may be queued, and how a queued write is applied.
 *
 * API (used by OfflineRepo; screens do not call it):
 *   insertPolicy(table)            'queue' | 'drop' | 'refuse'
 *   updatePolicy(table, patch)     'queue' | 'mirror' | 'refuse'  ('mirror' = a repeated derived invoice status)
 *   queueInsert(outbox, table, rows, generation)   -> the complete rows, exactly as the server would answer
 *   queueUpdate(outbox, table, id, patch, orgId, generation) -> the complete updated row
 *   queueUpload(outbox, upload, file, generation)  a file (a proof photo, SPEC 7.36) that goes before the rows using it
 *   droppedScanUsage(rows)         the local stand-in row for a scan_usage insert that is not stored
 *
 * A queued write runs on an in-memory LocalRepo built from the device's copy of every table, so the guards and
 * defaults of Mode Demo apply (double booking, invoice shape, lease checks, column defaults, updated_at). A guard
 * error is thrown to the caller and nothing is queued. The entry and the resulting row are stored in ONE step of the
 * mirror's queue (Outbox.mutate). A payment insert also works out the invoice's status in the copy only: the database
 * trigger does it on the server, so no entry is queued for it. Every entry carries the action it was queued in
 * (actionGroup.ts); an update carries only the fields that really change the row, and the row as it was before.
 */
import type { Insert, Row, TableName, Update } from '../../types/db'
import { TABLE_NAMES } from '../../types/db'
import { deriveInvoiceStatus } from '../../domain/billing'
import { newId } from '../ids'
import { currentAction } from './actionGroup'
import { emptyLocalDb, LocalRepo, tableHasUpdatedAt, type LocalDb } from '../repo/localRepo'
import { UPDATE_DENIED_MESSAGE } from '../repo/types'
import { type Outbox, type OutboxEntry, type QueuedUpload, reapplyTable, type StoredFile, uploadKey } from './outbox'
import type { MirrorStep } from './mirror'

const QUEUEABLE_INSERT: ReadonlySet<TableName> = new Set<TableName>(['tenants', 'leases', 'lease_addons', 'invoices', 'payments', 'expenses', 'waitlist', 'intake_messages'])
/** payments are insert-only: changing one needs the server (and the owner) */
const QUEUEABLE_UPDATE: ReadonlySet<TableName> = new Set<TableName>(['tenants', 'leases', 'lease_addons', 'invoices', 'expenses', 'waitlist'])

/**
 * Lease columns that stay online-only: status (check-out, cancel), the start date, the room (and kos), the tenant, the
 * rent type, the price per period and the check-out date. Notes, vehicle plate, planned check-out, deposit agreement
 * and the end date (an extension) may be queued.
 */
const LEASE_ONLINE_ONLY_COLUMNS: readonly string[] = ['status', 'start_date', 'room_id', 'property_id', 'tenant_id', 'period_type', 'price_per_period', 'checkout_date']

/** Same text as the server's unique index on (org_id, invoice_number), as translated by SupabaseRepo. */
export const INVOICE_NUMBER_TAKEN_MESSAGE = 'Nomor tagihan sudah dipakai. Coba lagi.'

/** The tables whose rows carry created_by (the database fills it with the signed-in user; here it is null). */
const CREATED_BY_TABLES: ReadonlySet<TableName> = new Set<TableName>(['payments', 'expenses', 'waitlist'])

/**
 * Chat messages (SPEC 7.36) are queued without an action, also outside runAsOfflineAction: each stands alone. A message
 * still on its way must not take a check-in saved at the same moment into "its" action (discarding the message would
 * then discard the check-in).
 */
export function isStandaloneInsert(table: TableName): boolean {
  return table === 'intake_messages'
}

const rec = (value: unknown) => value as Record<string, unknown>

/** Keys of a patch that carry a value (undefined is dropped by JSON anyway). */
function definedPatch(patch: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined))
}

export function insertPolicy(table: TableName): 'queue' | 'drop' | 'refuse' {
  if (table === 'scan_usage') return 'drop'
  return QUEUEABLE_INSERT.has(table) ? 'queue' : 'refuse'
}

/** An invoice patch whose only key is a status other than void: the feature layer repeating what the trigger derives. */
export function isDerivedStatusPatch(table: TableName, patch: Record<string, unknown>): boolean {
  if (table !== 'invoices') return false
  const keys = Object.keys(definedPatch(patch))
  return keys.length === 1 && keys[0] === 'status' && patch.status !== 'void'
}

export function updatePolicy(table: TableName, patch: Record<string, unknown>): 'queue' | 'mirror' | 'refuse' {
  if (!QUEUEABLE_UPDATE.has(table)) return 'refuse'
  const keys = Object.keys(definedPatch(patch))
  if (table === 'leases' && keys.some((k) => LEASE_ONLINE_ONLY_COLUMNS.includes(k))) return 'refuse'
  if (table === 'invoices') {
    if (patch.status === 'void') return 'refuse'
    if (isDerivedStatusPatch(table, patch)) return 'mirror'
  }
  return 'queue'
}

/** scan_usage is written by the server only; offline the call succeeds with a row that is not stored anywhere. */
export function droppedScanUsage(rows: readonly Insert<'scan_usage'>[]): Row<'scan_usage'>[] {
  const now = new Date().toISOString()
  return rows.map((row) => ({ ...row, id: (row as { id?: string }).id ?? newId(), created_at: (row as { created_at?: string }).created_at ?? now }) as unknown as Row<'scan_usage'>)
}

/** Every mirrored table of the device as a LocalRepo database (the unmirrored ones are empty). */
async function loadDb(step: MirrorStep): Promise<LocalDb> {
  const db = emptyLocalDb()
  for (const table of TABLE_NAMES) (db as unknown as Record<string, unknown[]>)[table] = Object.values(await step.rows(table))
  return db
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function asMap(rows: readonly Record<string, unknown>[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(rows.map((r) => [String(r.id), r]))
}

/** The row as the server would answer an insert: created_by null where the table has it, an invoice's status derived. */
function asServerRow(table: TableName, row: Record<string, unknown>): Record<string, unknown> {
  const next = { ...row }
  if (CREATED_BY_TABLES.has(table) && next.created_by === undefined) next.created_by = null
  // invoices_recalc_trigger: a new invoice is unpaid (or paid when nothing is owed), whatever the client wrote
  if (table === 'invoices' && next.status !== 'void') next.status = deriveInvoiceStatus(Number(next.total_amount), 0, next.status as never)
  return next
}

/**
 * Applies the inserts to the device's copy and queues one entry per row (insertMany keeps a shared groupId).
 * Throws what LocalRepo throws (guard errors) before anything is stored.
 */
export async function queueInsert<T extends TableName>(outbox: Outbox, table: T, rows: Insert<T>[], generation: number): Promise<Row<T>[]> {
  if (rows.length === 0) return []
  // the id is made here, so the row sent later is the row stored now (a repeated send is recognised by it)
  const sent: Record<string, unknown>[] = rows.map((row) => ({ ...rec(row), id: (row as { id?: string }).id ?? newId() }))
  const groupId = sent.length > 1 ? newId() : null
  const created = await outbox.mutate(async ({ state, step, save }) => {
    const db = await loadDb(step)
    if (table === 'invoices') {
      // the unique index (org_id, invoice_number) would refuse it on the server; say so now, so the caller numbers it again
      const taken = new Set(db.invoices.map((i) => `${i.org_id}|${i.invoice_number}`))
      for (const row of sent) {
        const key = `${String(row.org_id)}|${String(row.invoice_number)}`
        if (taken.has(key)) throw new Error(INVOICE_NUMBER_TAKEN_MESSAGE)
        taken.add(key)
      }
    }
    const local = new LocalRepo(db, { persist: false })
    const made = (await local.insertMany(table, sent as unknown as Insert<T>[])).map((r) => asServerRow(table, rec(r)))
    const now = new Date().toISOString()
    const action = isStandaloneInsert(table) ? null : currentAction()
    for (const row of made) {
      const entry: OutboxEntry = {
        id: newId(),
        seq: state.nextSeq++,
        groupId,
        createdAt: now,
        kind: 'insert',
        table,
        rowId: String(row.id),
        orgId: typeof row.org_id === 'string' ? row.org_id : null,
        row: sent.find((s) => s.id === row.id) ?? null,
        shown: row,
        patch: null,
        baseUpdatedAt: null,
        actionId: action?.id ?? null,
        actionLabel: action?.label ?? null,
        state: 'pending',
        holdReason: null,
        attempts: 0,
      }
      state.entries.push(entry)
    }
    // the queue first, then the rows: a failure in between leaves an entry (shown again at the next read), never a lone row
    await save()
    await step.put(table, { ...(await step.rows(table)), ...asMap(made) })
    await reapplyTable(table, step, state.entries)
    return made
  }, generation)
  if (!created) throw new Error(DEVICE_CLEARED_MESSAGE)
  outbox.notify('queued')
  return created as unknown as Row<T>[]
}

const readBytes = (file: Blob): Promise<ArrayBuffer> =>
  typeof file.arrayBuffer === 'function'
    ? file.arrayBuffer()
    : new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as ArrayBuffer)
        reader.onerror = () => reject(reader.error ?? new Error('Foto tidak dapat dibaca.'))
        reader.readAsArrayBuffer(file)
      })

/**
 * Queues the upload of one file, with its bytes, in the running action. The entry comes before the rows queued after it,
 * so the sender uploads the photo first. It does not wake the sender: the rows that use the file are about to be queued
 * (and they do), and a preflight should see the whole action.
 */
export async function queueUpload(outbox: Outbox, upload: QueuedUpload, file: Blob, generation: number): Promise<void> {
  const bytes = await readBytes(file)
  const orgId = upload.path.split('/')[0] || null
  const done = await outbox.mutate(async ({ state, step, save }) => {
    if (state.entries.some((e) => e.kind === 'upload' && e.rowId === upload.path)) return true
    const action = currentAction()
    const entry: OutboxEntry = {
      id: newId(),
      seq: state.nextSeq++,
      groupId: null,
      createdAt: new Date().toISOString(),
      kind: 'upload',
      table: 'payments',
      rowId: upload.path,
      orgId,
      row: null,
      shown: null,
      patch: null,
      upload,
      baseUpdatedAt: null,
      actionId: action?.id ?? null,
      actionLabel: action?.label ?? null,
      state: 'pending',
      holdReason: null,
      attempts: 0,
    }
    // the bytes first: an entry without its photo could never be sent
    await step.setKey(uploadKey(entry.id), { bytes, type: upload.contentType } satisfies StoredFile)
    state.entries.push(entry)
    try {
      await save()
    } catch (err) {
      await step.delKey(uploadKey(entry.id)).catch(() => undefined)
      throw err
    }
    return true
  }, generation)
  if (!done) throw new Error(DEVICE_CLEARED_MESSAGE)
}

export const DEVICE_CLEARED_MESSAGE = 'Data di perangkat ini baru saja dikosongkan (keluar). Masuk lagi lalu coba lagi.'

/**
 * Applies one update to the device's copy and queues it, with the row's updated_at as its base (see OutboxEntry).
 * A patch that only repeats a derived invoice status goes to the copy alone; a patch that changes nothing queues nothing
 * and returns the current row. Throws what LocalRepo throws.
 */
export async function queueUpdate<T extends TableName>(outbox: Outbox, table: T, id: string, patch: Update<T>, orgId: string | undefined, generation: number): Promise<Row<T>> {
  const clean = definedPatch(rec(patch))
  const mirrorOnly = isDerivedStatusPatch(table, clean)
  let unchanged = false
  const updated = await outbox.mutate(async ({ state, step, save }) => {
    const db = await loadDb(step)
    const before = (db[table] as unknown as Record<string, unknown>[]).find((r) => r.id === id && (!orgId || r.org_id === orgId))
    if (!before) throw new Error(UPDATE_DENIED_MESSAGE)
    if (mirrorOnly) {
      // the server trigger derives the status; the copy only follows it
      const next = { ...before, status: clean.status }
      await step.put(table, { ...(await step.rows(table)), [id]: next })
      await reapplyTable(table, step, state.entries)
      return next
    }
    // queue the minimal patch: a field the user left as it was is no change (and no reason for a conflict later)
    const changed = Object.fromEntries(Object.entries(clean).filter(([key, value]) => !sameValue(before[key], value)))
    if (Object.keys(changed).length === 0) {
      unchanged = true
      return before
    }
    const local = new LocalRepo(db, { persist: false })
    const next = rec(await local.update(table, id, changed as Update<T>, orgId))
    // what the server's version was when this was queued: the last queued entry of the row knows it (the copy's
    // updated_at is then a local stamp); a row made by a pending insert has none
    const last = [...state.entries].reverse().find((e) => e.table === table && e.rowId === id)
    const base = !tableHasUpdatedAt(table) ? null : last ? (last.kind === 'insert' ? null : last.baseUpdatedAt) : typeof before.updated_at === 'string' ? before.updated_at : null
    const action = currentAction()
    state.entries.push({
      id: newId(),
      seq: state.nextSeq++,
      groupId: null,
      createdAt: new Date().toISOString(),
      kind: 'update',
      table,
      rowId: id,
      orgId: orgId ?? (typeof before.org_id === 'string' ? before.org_id : null),
      row: null,
      shown: null,
      patch: changed,
      before,
      baseUpdatedAt: base,
      actionId: action?.id ?? null,
      actionLabel: action?.label ?? null,
      state: 'pending',
      holdReason: null,
      attempts: 0,
    })
    await save()
    await step.put(table, { ...(await step.rows(table)), [id]: next })
    await reapplyTable(table, step, state.entries)
    return next
  }, generation)
  if (!updated) throw new Error(DEVICE_CLEARED_MESSAGE)
  if (!mirrorOnly && !unchanged) outbox.notify('queued')
  return updated as unknown as Row<T>
}

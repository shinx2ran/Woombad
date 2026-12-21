/**
 * Test kit of the offline queue (SPEC 7.35, phase 2): a fake server, a way to make it fail like a lost connection or
 * refuse like the database, and a ready-made "device" (mirror, outbox, OfflineRepo, sender). Used by the tests only.
 */
import { vi } from 'vitest'
import type { Insert, Invoice, Row, TableName, Update } from '../../types/db'
import { deriveInvoiceStatus, paidAmountFor } from '../../domain/billing'
import { emptyLocalDb, LocalRepo, type LocalDb } from '../repo/localRepo'
import { OfflineRepo } from '../repo/offlineRepo'
import { runAsOfflineAction } from './actionGroup'
import type { Repo } from '../repo/types'
import type { LockRunner, OutboxSignal } from './crossTab'
import { MemoryKvStore } from './kvStore'
import { Mirror } from './mirror'
import { Outbox } from './outbox'
import { OutboxSync, type LockManagerLike } from './sync'

export const ORG = 'org-1'
const STAMP = '2026-12-01T00:00:00.000Z'
export const NOW = '2026-12-19T03:00:00.000Z'

/** The database as far as the queue cares: unique ids and invoice numbers, and the trigger that derives invoice status. */
export class FakeServer extends LocalRepo {
  constructor(db: LocalDb) {
    super(db, { persist: false, today: () => '2026-12-19' })
  }

  override async insertMany<T extends TableName>(table: T, rows: Insert<T>[]): Promise<Row<T>[]> {
    for (const row of rows as unknown as Record<string, unknown>[]) {
      if (row.id !== undefined && (await this.get(table, String(row.id)))) throw new Error(`duplicate key value violates unique constraint "${table}_pkey"`)
      if (table === 'invoices') {
        const taken = (await this.list('invoices')).some((i) => i.org_id === row.org_id && i.invoice_number === row.invoice_number)
        if (taken) throw new Error('Nomor tagihan sudah dipakai. Coba lagi.')
      }
    }
    const created = await super.insertMany(table, rows)
    if (table === 'payments') for (const p of created as unknown as { invoice_id: string | null }[]) if (p.invoice_id) await this.recalc(p.invoice_id)
    return created
  }

  /** payments_recalc_trigger: the invoice status follows the rent payments (the update stamps updated_at, as online). */
  private async recalc(invoiceId: string): Promise<void> {
    const invoice = await this.get('invoices', invoiceId)
    if (!invoice || invoice.status === 'void') return
    const paid = paidAmountFor(invoiceId, await this.list('payments', { where: { invoice_id: invoiceId } }))
    const status = deriveInvoiceStatus(invoice.total_amount, paid, invoice.status)
    if (status !== invoice.status) await this.update('invoices', invoiceId, { status })
  }
}

export interface Fail {
  /** 'insert:payments', 'update:expenses', ... */
  key: string
  error: Error
  /** only the first matching call (after the skipped ones) fails */
  once?: boolean
  /** let this many matching calls through first */
  skip?: number
}

export interface Control {
  /** every call fails with a failed fetch, before reaching the server */
  down: boolean
  /** the next call with this key is applied by the server and then fails with a failed fetch (the response is lost) */
  lose: string | null
  /** calls refused with this error before reaching the server */
  errors: Fail[]
  /** every call that reached the proxy: 'insert:payments:<id>', 'update:invoices:<id>', 'get:...', 'list:...' */
  log: string[]
}

/** The server behind a proxy that can be made to fail. Every method call is logged. */
export function flaky(server: Repo): { remote: Repo; ctl: Control } {
  const ctl: Control = { down: false, lose: null, errors: [], log: [] }
  const remote = new Proxy(server, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      return async (...args: unknown[]) => {
        const name = String(prop)
        const key = `${name}:${String(args[0])}`
        const id = name === 'insert' ? (args[1] as { id?: string }).id : name === 'get' || name === 'update' ? String(args[1]) : undefined
        ctl.log.push(id ? `${key}:${id}` : key)
        if (ctl.down) throw new TypeError('Failed to fetch')
        const index = ctl.errors.findIndex((e) => e.key === key)
        const fail = index >= 0 ? ctl.errors[index] : undefined
        if (fail?.skip) fail.skip--
        else if (fail) {
          if (fail.once) ctl.errors.splice(index, 1)
          throw fail.error
        }
        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args)
        if (ctl.lose === key) {
          ctl.lose = null
          throw new TypeError('Failed to fetch')
        }
        return result
      }
    },
  }) as Repo
  return { remote, ctl }
}

/** Rows the tests start from: one kos, two rooms, a tenant with an active monthly lease, two unpaid invoices. */
export function seedDb(): LocalDb {
  const db = emptyLocalDb()
  const ts = { created_at: STAMP, updated_at: STAMP }
  db.organizations.push({ id: ORG, name: 'Kos', created_by: 'u1', created_at: STAMP })
  db.organization_members.push({ id: 'm1', org_id: ORG, user_id: 'u1', email: 'a@b.c', role: 'owner', created_at: STAMP })
  db.properties.push({ id: 'P1', org_id: ORG, name: 'Kos Melati', address: null, notes: null, payment_info: null, logo_path: null, ...ts })
  const room = (id: string, name: string) => ({ id, org_id: ORG, property_id: 'P1', name, floor: null, price_daily: null, price_weekly: null, price_monthly: 1_000_000, status: 'active' as const, notes: null, ...ts })
  db.rooms.push(room('R1', 'A1'), room('R2', 'A2'))
  db.tenants.push({
    id: 'T1', org_id: ORG, property_id: 'P1', full_name: 'Budi', nik: null, id_type: 'ktp', id_number: null, nationality: null, phone: null, gender: null,
    birth_place: null, birth_date: null, address: null, religion: null, marital_status: null, occupation: null, emergency_contact_name: null,
    emergency_contact_phone: null, ktp_image_path: null, notes: null, ...ts,
  })
  db.leases.push({
    id: 'L1', org_id: ORG, property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'monthly', price_per_period: 1_000_000, deposit_amount: 500_000,
    start_date: '2026-12-01', end_date: '2026-12-31', status: 'active', checkout_date: null, planned_checkout_date: null, vehicle_plate: null, notes: null, ...ts,
  })
  const invoice = (id: string, number: string, total: number, start: string, end: string): Invoice => ({
    id, org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: number, invoice_type: 'rent', period_type: 'monthly', period_start: start, period_end: end,
    quantity: 1, base_amount: total, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: total, due_date: start, status: 'unpaid', notes: null, ...ts,
  })
  db.invoices.push(invoice('I1', 'INV-202612-0001', 1_000_000, '2026-12-01', '2026-12-31'), invoice('I2', 'INV-202612-0002', 500_000, '2027-01-01', '2027-01-15'))
  db.expenses.push({
    id: 'E1', org_id: ORG, property_id: null, lease_id: null, category: 'other', amount: 25_000, expense_date: '2026-12-10', description: 'Lampu', vendor: null,
    receipt_path: null, created_by: 'u1', ...ts,
  })
  return db
}

export function setOnline(online: boolean): void {
  vi.stubGlobal('navigator', { onLine: online })
}

/** Moves the (faked) clock on, so rows changed one after the other get different updated_at values. */
export function advance(ms = 1000): void {
  vi.setSystemTime(Date.now() + ms)
}

export function payment(invoiceId: string, amount: number, extra: Record<string, unknown> = {}): Insert<'payments'> {
  return { org_id: ORG, property_id: 'P1', invoice_id: invoiceId, lease_id: 'L1', amount, paid_at: '2026-12-19', method: 'cash', kind: 'rent', notes: null, ...extra } as Insert<'payments'>
}

export function expense(amount: number, extra: Record<string, unknown> = {}): Insert<'expenses'> {
  return { org_id: ORG, property_id: null, lease_id: null, category: 'other', amount, expense_date: '2026-12-19', description: 'Tes', vendor: null, receipt_path: null, ...extra } as Insert<'expenses'>
}

export function update<T extends TableName>(patch: Update<T>): Update<T> {
  return patch
}

/** A lock manager of one process: a request with ifAvailable is refused while another holds the lock. */
export function fakeLocks(): LockManagerLike {
  let held = false
  return {
    async request(_name, _options, callback) {
      if (held) return callback(null)
      held = true
      try {
        return await callback({})
      } finally {
        held = false
      }
    },
  }
}

/** The store lock of several tabs in one process: one holder at a time, in the order asked (what navigator.locks gives). */
export function fakeStoreLock(): LockRunner {
  let tail: Promise<unknown> = Promise.resolve()
  return (work) => {
    const run = tail.then(work, work)
    tail = run.catch(() => undefined)
    return run
  }
}

/** BroadcastChannel of one process: every signal made here hears the others (not itself). */
export function fakeSignalHub(): () => OutboxSignal {
  const members = new Set<{ listener: (() => void) | null }>()
  return () => {
    const me: { listener: (() => void) | null } = { listener: null }
    members.add(me)
    return {
      notify: () => {
        for (const other of members) if (other !== me) other.listener?.()
      },
      subscribe: (listener) => {
        me.listener = listener
        return () => {
          me.listener = null
        }
      },
    }
  }
}

/**
 * The app's repo as the screens use it: every write is made inside an offline action (queueing is default-deny, see
 * actionGroup.ts), one action per call unless the test opens its own (a call inside it joins it). `device.rawRepo` is the
 * OfflineRepo itself, for a test of what happens to a write outside any action.
 */
export function inActions(repo: OfflineRepo): OfflineRepo {
  return new Proxy(repo, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      if (typeof value !== 'function') return value
      const bound = (value as (...args: unknown[]) => unknown).bind(target)
      if (prop === 'insert' || prop === 'insertMany' || prop === 'update') return (...args: unknown[]) => runAsOfflineAction('Tes', async () => bound(...args))
      return bound
    },
  })
}

/** A device: its copy (mirror + outbox), the app's repo on top of a fake server, and the sender. */
export async function makeDevice(
  options: { server?: FakeServer; mirror?: Mirror; store?: MemoryKvStore; locks?: LockManagerLike | null; storeLock?: LockRunner; signal?: OutboxSignal } = {},
) {
  const server = options.server ?? new FakeServer(seedDb())
  const { remote, ctl } = flaky(server)
  const store = options.store ?? new MemoryKvStore()
  const mirror = options.mirror ?? new Mirror(store, () => new Date(NOW), options.storeLock)
  const outbox = new Outbox(mirror, { signal: options.signal ?? null })
  const rawRepo = new OfflineRepo(remote, mirror, outbox)
  const repo = inActions(rawRepo)
  const sync = new OutboxSync({ remote, mirror, outbox, orgId: ORG, locks: options.locks === undefined ? null : options.locks })
  await mirror.refreshAll(ORG, remote)
  ctl.log.length = 0
  return { server, remote, ctl, store, mirror, outbox, repo, rawRepo, sync }
}

export const sent = (ctl: Control, prefix: string) => ctl.log.filter((l) => l.startsWith(prefix))

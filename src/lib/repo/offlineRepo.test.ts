import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryKvStore } from '../offline/kvStore'
import { Mirror } from '../offline/mirror'
import { buildDemoDb, DEMO_ORG_ID } from './demoSeed'
import { LocalRepo } from './localRepo'
import { OfflineRepo } from './offlineRepo'
import type { Repo } from './types'
import { applyListOptions } from './listOptions'
import { newId } from '../ids'

/** A LocalRepo that can be made to fail like a lost connection (or any other error) on every call. */
function flaky(local: LocalRepo) {
  const state: { failWith: Error | null; failTables: Set<string> } = { failWith: null, failTables: new Set() }
  const remote = new Proxy(local, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (state.failWith) return Promise.reject(state.failWith)
        if ((prop === 'list' || prop === 'get') && state.failTables.has(String(args[0]))) return Promise.reject(new Error('permission denied for table'))
        return (value as (...a: unknown[]) => unknown).apply(target, args)
      }
    },
  }) as unknown as Repo
  return { remote, state }
}

const networkDown = () => new TypeError('Failed to fetch')

function setup() {
  const local = new LocalRepo(buildDemoDb(new Date(2026, 9, 12)))
  const { remote, state } = flaky(local)
  const store = new MemoryKvStore()
  const mirror = new Mirror(store, () => new Date('2026-12-19T03:00:00Z'))
  const repo = new OfflineRepo(remote, mirror)
  return { local, remote, state, store, mirror, repo }
}

const org = { where: { org_id: DEMO_ORG_ID } }

describe('OfflineRepo', () => {
  beforeEach(() => vi.stubGlobal('navigator', { onLine: true }))
  afterEach(() => vi.unstubAllGlobals())

  it('feeds the mirror from an online list and answers the same list from it when the network fails', async () => {
    const { repo, state, local } = setup()
    const online = await repo.list('rooms', org)
    expect(online.length).toBeGreaterThan(1)
    state.failWith = networkDown()
    const offline = await repo.list('rooms', org)
    expect(offline).toEqual(online)
    expect(offline).toEqual(await local.list('rooms', org))
  })

  it('answers from the mirror straight away when the browser says it is offline', async () => {
    const { repo, state, remote } = setup()
    await repo.list('rooms', org)
    const spy = vi.spyOn(remote, 'list')
    vi.stubGlobal('navigator', { onLine: false })
    state.failWith = new Error('would hang')
    const rows = await repo.list('rooms', org)
    expect(rows.length).toBeGreaterThan(1)
    expect(spy).not.toHaveBeenCalled()
  })

  it('applies where, orderBy and limit when answering offline', async () => {
    const { repo, state } = setup()
    const all = await repo.list('rooms', org)
    state.failWith = networkDown()
    const opts = { where: { org_id: DEMO_ORG_ID, property_id: all[0].property_id }, orderBy: { column: 'name' as const, ascending: true }, limit: 2 }
    const rows = await repo.list('rooms', opts)
    expect(rows).toEqual(applyListOptions(all, opts))
    expect(rows.length).toBe(2)
    expect(rows[0].name <= rows[1].name).toBe(true)
  })

  it('a filtered list adds its rows and does not drop the others; an unfiltered one replaces the table', async () => {
    const { repo, state, local, mirror } = setup()
    const all = await repo.list('expenses', org)
    const first = all[0]
    // the same row, changed on the server, comes back through a filtered list
    await local.update('expenses', first.id, { description: 'baru' })
    await repo.list('expenses', { where: { org_id: DEMO_ORG_ID, id: first.id } })
    state.failWith = networkDown()
    const offline = await repo.list('expenses', org)
    expect(offline.length).toBe(all.length)
    expect(offline.find((r) => r.id === first.id)?.description).toBe('baru')

    // a row deleted on the server disappears at the next unfiltered list
    state.failWith = null
    await local.remove('expenses', first.id)
    await repo.list('expenses', org)
    expect((await mirror.read('expenses'))?.rows.some((r) => r.id === first.id)).toBe(false)
  })

  it('an unfiltered list of one organisation keeps the rows of another one', async () => {
    const { mirror } = setup()
    const base = { property_id: 'p', floor: null, price_daily: null, price_weekly: null, price_monthly: null, status: 'available', notes: null, created_at: 'x', updated_at: 'x' }
    await mirror.replaceTable('rooms', 'org-a', [{ ...base, id: 'a1', org_id: 'org-a', name: 'A' }] as never)
    await mirror.replaceTable('rooms', 'org-b', [{ ...base, id: 'b1', org_id: 'org-b', name: 'B' }] as never)
    expect((await mirror.read('rooms'))?.rows.map((r) => r.id).sort()).toEqual(['a1', 'b1'])
  })

  it('rethrows the network error for a table the mirror never held', async () => {
    const { repo, state } = setup()
    state.failWith = networkDown()
    await expect(repo.list('expenses', org)).rejects.toBe(state.failWith)
    await expect(repo.get('rooms', 'x')).rejects.toBe(state.failWith)
    // a table filled only by single reads does not answer lists
    state.failWith = null
    const room = (await repo.list('rooms', org))[0]
    const { repo: other, state: otherState } = setup()
    await other.get('rooms', room.id)
    otherState.failWith = networkDown()
    await expect(other.list('rooms', org)).rejects.toBe(otherState.failWith)
  })

  it('does not answer a refused read (permission, validation) from the mirror', async () => {
    const { repo, state } = setup()
    await repo.list('rooms', org)
    state.failWith = new Error('Anda tidak memiliki izin untuk tindakan ini.')
    await expect(repo.list('rooms', org)).rejects.toThrow('izin')
    await expect(repo.get('rooms', 'x')).rejects.toThrow('izin')
  })

  it('a get is stored, answered offline, and removed when the server says the row is gone', async () => {
    const { repo, state, local } = setup()
    const row = (await local.list('expenses', org))[0]
    expect(await repo.get('expenses', row.id)).toEqual(row)
    state.failWith = networkDown()
    expect(await repo.get('expenses', row.id)).toEqual(row)
    state.failWith = null
    await local.remove('expenses', row.id)
    expect(await repo.get('expenses', row.id)).toBeNull()
    state.failWith = networkDown()
    expect(await repo.get('expenses', row.id)).toBeNull()
  })

  it('passes writes straight through, and they fail offline with the network error', async () => {
    const { repo, state, local } = setup()
    const rooms = await repo.list('rooms', org)
    const created = await repo.insert('expenses', {
      id: newId(),
      org_id: DEMO_ORG_ID,
      property_id: null,
      category: 'lainnya',
      amount: 1000,
      expense_date: '2026-10-12',
      description: 'tes',
      receipt_path: null,
      notes: null,
    } as never)
    expect(await local.get('expenses', created.id)).toEqual(created)

    state.failWith = networkDown()
    vi.stubGlobal('navigator', { onLine: false })
    await expect(repo.update('rooms', rooms[0].id, { notes: 'x' })).rejects.toBe(state.failWith)
    await expect(repo.remove('rooms', rooms[0].id)).rejects.toBe(state.failWith)
    await expect(repo.insert('rooms', {} as never)).rejects.toBe(state.failWith)
    await expect(repo.ensureMembership({ id: 'u', email: null })).rejects.toBe(state.failWith)
    expect(await local.get('rooms', rooms[0].id)).not.toBeNull()
  })

  it('a successful write updates the copy, so a deleted row does not come back offline', async () => {
    const { repo, state } = setup()
    const rows = await repo.list('expenses', org)
    await repo.update('expenses', rows[0].id, { description: 'ubah' })
    await repo.remove('expenses', rows[1].id)
    state.failWith = networkDown()
    const offline = await repo.list('expenses', org)
    expect(offline.some((r) => r.id === rows[1].id)).toBe(false)
    expect(offline.find((r) => r.id === rows[0].id)?.description).toBe('ubah')
  })

  it('an online read still succeeds when the store fails', async () => {
    const local = new LocalRepo(buildDemoDb(new Date(2026, 9, 12)))
    const broken = new MemoryKvStore()
    vi.spyOn(broken, 'get').mockRejectedValue(new Error('disk'))
    vi.spyOn(broken, 'set').mockRejectedValue(new Error('disk'))
    const repo = new OfflineRepo(local, new Mirror(broken))
    expect((await repo.list('rooms', org)).length).toBeGreaterThan(1)
    expect(await repo.get('organizations', DEMO_ORG_ID)).not.toBeNull()
  })
})

describe('Mirror', () => {
  beforeEach(() => vi.stubGlobal('navigator', { onLine: true }))
  afterEach(() => vi.unstubAllGlobals())

  it('clear empties everything, also for lists afterwards', async () => {
    const { repo, mirror, state } = setup()
    await repo.list('rooms', org)
    await mirror.refreshAll(DEMO_ORG_ID, repo)
    expect(await mirror.lastFullSync()).not.toBeNull()
    await mirror.clear()
    expect(await mirror.read('rooms')).toBeNull()
    expect(await mirror.lastFullSync()).toBeNull()
    state.failWith = networkDown()
    await expect(repo.list('rooms', org)).rejects.toBe(state.failWith)
  })

  it('refreshAll reads every organisation table, continues past a table it cannot read and records one sync time', async () => {
    const { remote, state, mirror } = setup()
    state.failTables.add('audit_log')
    const result = await mirror.refreshAll(DEMO_ORG_ID, remote)
    expect(result).toEqual({ ok: true, failed: ['audit_log'] })
    expect((await mirror.read('rooms'))?.rows.length).toBeGreaterThan(1)
    expect(await mirror.read('audit_log')).toBeNull()
    expect((await mirror.read('organizations'))?.rows.length).toBe(1)
    expect(await mirror.lastFullSync()).toEqual({ orgId: DEMO_ORG_ID, at: '2026-12-19T03:00:00.000Z' })
  })

  it('refreshAll stops on a network failure and records nothing', async () => {
    const { remote, state, mirror } = setup()
    state.failWith = networkDown()
    expect((await mirror.refreshAll(DEMO_ORG_ID, remote)).ok).toBe(false)
    expect(await mirror.lastFullSync()).toBeNull()
  })

  it('refreshAll does not replace the copy with the empty answer of an unauthenticated request', async () => {
    const { remote, repo, mirror, local } = setup()
    await repo.list('rooms', org)
    // a server that answers with no rows at all, as row-level security does for a request without a valid sign-in
    const empty = new Proxy(local, {
      get: (t, p, r) => (p === 'list' ? async () => [] : Reflect.get(t, p, r)),
    }) as unknown as Repo
    expect((await mirror.refreshAll(DEMO_ORG_ID, empty)).ok).toBe(false)
    expect((await mirror.read('rooms'))?.rows.length).toBeGreaterThan(1)
    expect(remote).toBeDefined()
  })
})

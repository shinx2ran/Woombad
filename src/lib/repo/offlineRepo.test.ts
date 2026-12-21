import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryKvStore } from '../offline/kvStore'
import { Mirror } from '../offline/mirror'
import { buildDemoDb, DEMO_ORG_ID } from './demoSeed'
import { LocalRepo } from './localRepo'
import { OfflineRepo } from './offlineRepo'
import { OfflineRefusedError } from '../offline/outbox'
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
    // the server breaks ties by id (finding 8); the demo LocalRepo behind this fake keeps stored order
    expect(offline).toEqual(applyListOptions(online, org, { tiebreakById: true }))
    expect(offline).toEqual(applyListOptions(await local.list('rooms', org), org, { tiebreakById: true }))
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
    // the table was never listed, so "not held" is unknown, not "not found" (finding 5): the network error stands
    state.failWith = networkDown()
    await expect(repo.get('expenses', row.id)).rejects.toBe(state.failWith)
    // once a full list covered the table, an absent row is a real "not found"
    state.failWith = null
    await repo.list('expenses', org)
    state.failWith = networkDown()
    expect(await repo.get('expenses', row.id)).toBeNull()
  })

  it('passes writes straight through online; offline, what cannot be queued is refused and RPCs fail with the network error', async () => {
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
    // phase 2 changes this expectation: these writes cannot be queued, so they are refused before anything is sent
    // (they used to reach the server and fail with the network error); the refusal is not a fetch failure
    await expect(repo.update('rooms', rooms[0].id, { notes: 'x' })).rejects.toBeInstanceOf(OfflineRefusedError)
    await expect(repo.remove('rooms', rooms[0].id)).rejects.toBeInstanceOf(OfflineRefusedError)
    await expect(repo.insert('rooms', {} as never)).rejects.toBeInstanceOf(OfflineRefusedError)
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
    // (audit_log is never mirrored any more, so another table plays the one the member cannot read)
    state.failTables.add('waitlist')
    const result = await mirror.refreshAll(DEMO_ORG_ID, remote)
    expect(result).toEqual({ ok: true, failed: ['waitlist'] })
    expect((await mirror.read('rooms'))?.rows.length).toBeGreaterThan(1)
    expect(await mirror.read('waitlist')).toBeNull()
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

/** Remote whose next call to `method` waits for `release()`, answering with what it saw when it was called. */
function holdNext(remote: Repo, method: 'list' | 'get') {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const real = (remote[method] as (...a: unknown[]) => Promise<unknown>).bind(remote)
  vi.spyOn(remote, method).mockImplementationOnce(((...args: unknown[]) => {
    const answer = real(...args)
    return gate.then(() => answer)
  }) as never)
  return release
}

describe('Mirror: late answers (findings 2 and 4)', () => {
  beforeEach(() => vi.stubGlobal('navigator', { onLine: true }))
  afterEach(() => vi.unstubAllGlobals())

  it('a list still in flight when the device is cleared leaves nothing for the next user', async () => {
    const { repo, remote, mirror } = setup()
    const release = holdNext(remote, 'list')
    const inflight = repo.list('rooms', org)
    await mirror.clear()
    release()
    expect((await inflight).length).toBeGreaterThan(1)
    expect(await mirror.read('rooms')).toBeNull()
  })

  it('a refreshAll pass running during a clear stops and writes nothing more', async () => {
    const { repo, remote, mirror } = setup()
    const release = holdNext(remote, 'list')
    // the first table of the pass is held; the clear lands while it is in flight
    const pass = mirror.refreshAll(DEMO_ORG_ID, repo)
    await mirror.clear()
    release()
    expect((await pass).ok).toBe(false)
    for (const table of ['organization_members', 'rooms', 'tenants', 'organizations'] as const) expect(await mirror.read(table)).toBeNull()
    expect(await mirror.lastFullSync()).toBeNull()
  })

  it('a refreshAll pass cleared between two tables does not go on to the next', async () => {
    const { remote, mirror } = setup()
    const listed: string[] = []
    const watching = new Proxy(remote, {
      get: (t, p, r) =>
        p === 'list'
          ? async (table: string, opts: never) => {
              listed.push(table)
              const rows = await (t.list as (...a: unknown[]) => Promise<unknown[]>)(table, opts)
              if (table === 'organization_members') void mirror.clear()
              return rows
            }
          : Reflect.get(t, p, r),
    }) as unknown as Repo
    expect((await mirror.refreshAll(DEMO_ORG_ID, watching)).ok).toBe(false)
    expect(listed).toEqual(['organization_members'])
    expect(await mirror.read('rooms')).toBeNull()
  })

  it('a list requested before a local write does not overwrite the newer row when it arrives', async () => {
    const { repo, remote, local } = setup()
    const rows = await repo.list('expenses', org)
    const snapshot = await local.list('expenses', org)
    const release = holdNext(remote, 'list')
    const inflight = repo.list('expenses', org)
    await repo.update('expenses', rows[0].id, { description: 'versi baru' })
    release()
    // the caller still gets the answer it asked for; the copy keeps the newer row
    expect(snapshot.find((r) => r.id === rows[0].id)?.description).not.toBe('versi baru')
    await inflight
    vi.stubGlobal('navigator', { onLine: false })
    expect((await repo.list('expenses', org)).find((r) => r.id === rows[0].id)?.description).toBe('versi baru')
  })

  it('a get requested before a local write does not overwrite the newer row either', async () => {
    const { repo, remote } = setup()
    const rows = await repo.list('expenses', org)
    const release = holdNext(remote, 'get')
    const inflight = repo.get('expenses', rows[0].id)
    await repo.update('expenses', rows[0].id, { description: 'versi baru' })
    release()
    await inflight
    vi.stubGlobal('navigator', { onLine: false })
    expect((await repo.get('expenses', rows[0].id))?.description).toBe('versi baru')
  })

  it('a refreshAll table requested before a local write is skipped, the write stays', async () => {
    const { repo, remote, mirror } = setup()
    const rows = await repo.list('expenses', org)
    const release = holdNext(remote, 'list')
    // hold the first list of the pass (organization_members); write to that table meanwhile
    const pass = mirror.refreshAll(DEMO_ORG_ID, repo)
    const member = (await repo.list('organization_members', org))[0]
    await repo.update('organization_members', member.id, { email: 'baru@contoh.id' } as never)
    release()
    await pass
    expect((await mirror.read('organization_members'))?.rows.find((r) => r.id === member.id)?.email).toBe('baru@contoh.id')
    expect(rows.length).toBeGreaterThan(0)
  })
})

describe('Mirror: what marks a table as listed (findings 3 and 5)', () => {
  beforeEach(() => vi.stubGlobal('navigator', { onLine: true }))
  afterEach(() => vi.unstubAllGlobals())

  it('filtered, dated or limited lists only add rows: offline the table is not answered as if complete', async () => {
    const { repo, state, mirror } = setup()
    const all = await repo.list('rooms', org)
    for (const opts of [
      { where: { org_id: DEMO_ORG_ID, property_id: all[0].property_id } },
      { where: { org_id: DEMO_ORG_ID }, limit: 1 },
      { where: { org_id: DEMO_ORG_ID }, gte: { created_at: '2000-01-01' } },
      { where: { org_id: DEMO_ORG_ID }, lte: { created_at: '2999-01-01' } },
    ]) {
      await mirror.clear()
      await repo.list('rooms', opts as never)
      expect((await mirror.read('rooms'))?.listed).toBe(false)
      state.failWith = networkDown()
      await expect(repo.list('rooms', org)).rejects.toBe(state.failWith)
      state.failWith = null
    }
    await repo.list('rooms', org)
    expect((await mirror.read('rooms'))?.listed).toBe(true)
  })

  it('a row that is not held is unknown while the table was never listed, and not found once it was', async () => {
    const { repo, mirror } = setup()
    const room = (await repo.list('rooms', org))[0]
    await mirror.clear()
    await mirror.upsert('rooms', [room])
    expect(await mirror.get('rooms', 'tidak-ada')).toBeNull()
    expect((await mirror.get('rooms', room.id))?.row).toEqual(room)
    await repo.list('rooms', org)
    expect(await mirror.get('rooms', 'tidak-ada')).toEqual({ row: null })
  })
})

describe('Mirror: tables that are never copied (finding 6b)', () => {
  beforeEach(() => vi.stubGlobal('navigator', { onLine: true }))
  afterEach(() => vi.unstubAllGlobals())

  it('audit_log and scan_usage are not read by refreshAll, not filled from list/get, and fail offline as before', async () => {
    const { repo, remote, state, mirror } = setup()
    const spy = vi.spyOn(remote, 'list')
    const result = await mirror.refreshAll(DEMO_ORG_ID, remote)
    expect(result.ok).toBe(true)
    const asked = spy.mock.calls.map((c) => c[0])
    expect(asked).not.toContain('audit_log')
    expect(asked).not.toContain('scan_usage')
    expect(asked).toContain('rooms')
    for (const table of ['audit_log', 'scan_usage'] as const) {
      await repo.list(table, org)
      await repo.get(table, 'x')
      expect(await mirror.read(table)).toBeNull()
      state.failWith = networkDown()
      await expect(repo.list(table, org)).rejects.toBe(state.failWith)
      await expect(repo.get(table, 'x')).rejects.toBe(state.failWith)
      state.failWith = null
    }
  })
})

describe('OfflineRepo: strict network check (finding 7)', () => {
  beforeEach(() => vi.stubGlobal('navigator', { onLine: true }))
  afterEach(() => vi.unstubAllGlobals())

  it('a refusal that arrives as the browser goes offline is rethrown, not answered from the copy', async () => {
    const { repo, remote } = setup()
    await repo.list('rooms', org)
    const room = (await repo.list('rooms', org))[0]
    const refuse = (): never => {
      vi.stubGlobal('navigator', { onLine: false })
      throw new Error('permission denied for table rooms')
    }
    vi.spyOn(remote, 'list').mockImplementationOnce(async () => refuse())
    await expect(repo.list('rooms', org)).rejects.toThrow('permission denied')
    vi.stubGlobal('navigator', { onLine: true })
    vi.spyOn(remote, 'get').mockImplementationOnce(async () => refuse())
    await expect(repo.get('rooms', room.id)).rejects.toThrow('permission denied')
  })

  it('a failed fetch is still answered from the copy while navigator.onLine says online', async () => {
    const { repo, state } = setup()
    const online = await repo.list('rooms', org)
    state.failWith = networkDown()
    expect(await repo.list('rooms', org)).toEqual(applyListOptions(online, org, { tiebreakById: true }))
  })
})

describe('Mirror: list order on ties (finding 8)', () => {
  beforeEach(() => vi.stubGlobal('navigator', { onLine: true }))
  afterEach(() => vi.unstubAllGlobals())

  it('rows with the same sort value come out by id ascending offline, as the server answers; Mode Demo is unchanged', async () => {
    const { mirror } = setup()
    const base = { property_id: 'p', floor: null, price_daily: null, price_weekly: null, price_monthly: null, status: 'available', notes: null, created_at: 'same', updated_at: 'x', org_id: 'o' }
    const rows = ['c', 'a', 'b'].map((id) => ({ ...base, id, name: 'sama' }))
    await mirror.replaceTable('rooms', 'o', rows as never)
    expect((await mirror.list('rooms', { where: { org_id: 'o' } }))?.map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect((await mirror.list('rooms', { where: { org_id: 'o' }, orderBy: { column: 'name', ascending: false } }))?.map((r) => r.id)).toEqual(['a', 'b', 'c'])
    // LocalRepo does not pass the option: ties keep their stored order
    expect(applyListOptions(rows as never[], { where: { org_id: 'o' } } as never).map((r) => (r as { id: string }).id)).toEqual(['c', 'a', 'b'])
  })
})

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MemoryKvStore, setKvStoreForTests } from '../offline/kvStore'
import { Mirror, setMirrorForTests } from '../offline/mirror'
import { Outbox } from '../offline/outbox'
import { SupabaseAuth } from './supabaseAuth'

type Callback = (event: string, session: unknown) => void

function authWithEvents() {
  let emit: Callback = () => undefined
  const sb = {
    auth: {
      signOut: async () => ({ error: null }),
      onAuthStateChange: (cb: Callback) => {
        emit = cb
        return { data: { subscription: { unsubscribe: () => undefined } } }
      },
    },
  } as unknown as SupabaseClient
  const seen: unknown[] = []
  const auth = new SupabaseAuth(sb)
  auth.onAuthStateChange((s) => seen.push(s))
  return { emit: (event: string, session: unknown) => emit(event, session), seen, auth }
}

const KEY = 'sb-test-auth-token'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('SupabaseAuth.onAuthStateChange without a connection (SPEC 7.35)', () => {
  it('keeps the stored user when the start-up event has no session and the browser is offline', () => {
    localStorage.setItem(KEY, JSON.stringify({ user: { id: 'u1', email: 'a@b.c' } }))
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { emit, seen } = authWithEvents()
    emit('INITIAL_SESSION', null)
    expect(seen).toEqual([{ user: { id: 'u1', email: 'a@b.c' } }])
  })

  it('reports no session when nothing is stored, also offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { emit, seen } = authWithEvents()
    emit('INITIAL_SESSION', null)
    expect(seen).toEqual([null])
  })

  it('reports no session online, even with a stored session', () => {
    localStorage.setItem(KEY, JSON.stringify({ user: { id: 'u1', email: 'a@b.c' } }))
    const { emit, seen } = authWithEvents()
    emit('INITIAL_SESSION', null)
    expect(seen).toEqual([null])
  })

  it('a sign-out always ends the session', () => {
    localStorage.setItem(KEY, JSON.stringify({ user: { id: 'u1', email: 'a@b.c' } }))
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { emit, seen } = authWithEvents()
    emit('SIGNED_OUT', null)
    expect(seen).toEqual([null])
  })
})

describe('SupabaseAuth: a session that ends by itself (SPEC 7.35, phase 2)', () => {
  async function deviceWithPendingEntry() {
    const store = new MemoryKvStore()
    setKvStoreForTests(store)
    const mirror = new Mirror(store)
    setMirrorForTests(mirror)
    const outbox = new Outbox(mirror)
    await mirror.upsert('expenses', [{ id: 'E1', org_id: 'o' }] as never)
    await outbox.mutate(async ({ state }) => {
      state.entries.push({
        id: 'q1', seq: state.nextSeq++, groupId: null, createdAt: 'x', kind: 'insert', table: 'expenses', rowId: 'E2', orgId: 'o', row: { id: 'E2' }, shown: { id: 'E2', org_id: 'o' },
        patch: null, baseUpdatedAt: null, state: 'pending', holdReason: null, attempts: 0,
      })
    })
    return { mirror, outbox }
  }
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

  afterEach(() => {
    setMirrorForTests(null)
    setKvStoreForTests(null)
  })

  it('a SIGNED_OUT nobody asked for keeps the copy and the queue while entries are pending, and still ends the session', async () => {
    const { mirror, outbox } = await deviceWithPendingEntry()
    const { emit, seen } = authWithEvents()
    emit('SIGNED_OUT', null)
    await flush()
    expect(seen).toEqual([null])
    expect(await outbox.entries()).toHaveLength(1)
    expect((await mirror.read('expenses'))?.rows).toHaveLength(1)
  })

  it('a SIGNED_OUT with nothing pending clears the copy as before', async () => {
    const store = new MemoryKvStore()
    setKvStoreForTests(store)
    const mirror = new Mirror(store)
    setMirrorForTests(mirror)
    await mirror.upsert('expenses', [{ id: 'E1', org_id: 'o' }] as never)
    const { emit } = authWithEvents()
    emit('SIGNED_OUT', null)
    await flush()
    expect(await mirror.read('expenses')).toBeNull()
  })

  it('an explicit sign-out clears everything, the queue included', async () => {
    const { mirror, outbox } = await deviceWithPendingEntry()
    const { auth } = authWithEvents()
    await auth.signOut()
    expect(await outbox.entries()).toEqual([])
    expect(await mirror.read('expenses')).toBeNull()
  })
})

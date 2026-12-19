// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { decideSession, readStoredUser } from './offlineSession'
import { SupabaseAuth } from './supabaseAuth'
import { MemoryKvStore, setKvStoreForTests } from '../offline/kvStore'
import { cacheMembership, readCachedMembership } from '../offline/userData'

const KEY = 'sb-abcdefgh-auth-token'
const stored = { id: 'u1', email: 'a@contoh.id' }

function storeSession(user: unknown = { id: 'u1', email: 'a@contoh.id' }) {
  localStorage.setItem(KEY, JSON.stringify({ access_token: 'x', refresh_token: 'y', expires_at: 1, user }))
}

describe('decideSession', () => {
  it('uses the stored user only when the server did not answer', () => {
    // refresh request failed to get an answer
    expect(decideSession({ session: null, error: { name: 'AuthRetryableFetchError' }, stored, browserOffline: false })).toEqual({ user: stored })
    // browser offline
    expect(decideSession({ session: null, error: null, stored, browserOffline: true })).toEqual({ user: stored })
  })

  it('shows the login when the server answered that the session is invalid, or nothing is stored', () => {
    expect(decideSession({ session: null, error: { name: 'AuthApiError' }, stored, browserOffline: false })).toBeNull()
    expect(decideSession({ session: null, error: null, stored, browserOffline: false })).toBeNull()
    expect(decideSession({ session: null, error: { name: 'AuthRetryableFetchError' }, stored: null, browserOffline: true })).toBeNull()
  })

  it('keeps the real session when supabase-js has one', () => {
    const real = { user: { id: 'u2', email: null } }
    expect(decideSession({ session: real, error: null, stored, browserOffline: true })).toBe(real)
  })
})

describe('readStoredUser', () => {
  beforeEach(() => localStorage.clear())

  it('reads id and email from the stored session, and nothing when there is none', () => {
    expect(readStoredUser()).toBeNull()
    storeSession()
    expect(readStoredUser()).toEqual(stored)
    localStorage.clear()
    storeSession({ id: 'u3' })
    expect(readStoredUser()).toEqual({ id: 'u3', email: null })
  })

  it('reads the user kept next to the session, and ignores unreadable data', () => {
    localStorage.setItem(KEY, JSON.stringify({ access_token: 'x' }))
    localStorage.setItem(`${KEY}-user`, JSON.stringify({ user: { id: 'u4', email: 'b@contoh.id' } }))
    expect(readStoredUser()).toEqual({ id: 'u4', email: 'b@contoh.id' })
    localStorage.clear()
    localStorage.setItem(KEY, '{broken')
    expect(readStoredUser()).toBeNull()
  })
})

/** supabase-js stand-in: getSession answers like auth-js does after a refresh that got no answer / a refusal. */
function fakeClient(getSession: () => Promise<unknown>) {
  const signOut = vi.fn(async () => ({ error: null }))
  return { sb: { auth: { getSession, signOut, onAuthStateChange: vi.fn() } } as unknown as SupabaseClient, signOut }
}

describe('SupabaseAuth.getSession offline', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('navigator', { onLine: true })
    setKvStoreForTests(new MemoryKvStore())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    setKvStoreForTests(null)
  })

  it('opens with the stored user when the refresh got no answer', async () => {
    storeSession()
    const { sb } = fakeClient(async () => ({ data: { session: null }, error: { name: 'AuthRetryableFetchError' } }))
    expect(await new SupabaseAuth(sb).getSession()).toEqual({ user: stored })
  })

  it('shows the login when the server said the session is invalid (supabase-js removed it)', async () => {
    const { sb } = fakeClient(async () => ({ data: { session: null }, error: { name: 'AuthApiError' } }))
    expect(await new SupabaseAuth(sb).getSession()).toBeNull()
  })

  it('does not wait for supabase-js to give up its retries when the browser is offline', async () => {
    vi.useFakeTimers()
    storeSession()
    vi.stubGlobal('navigator', { onLine: false })
    const { sb } = fakeClient(() => new Promise(() => undefined))
    const result = new SupabaseAuth(sb).getSession()
    await vi.advanceTimersByTimeAsync(3100)
    expect(await result).toEqual({ user: stored })
  })

  it('keeps waiting for supabase-js when the server is reachable but slow', async () => {
    vi.useFakeTimers()
    storeSession()
    let answer: (v: unknown) => void = () => undefined
    const { sb } = fakeClient(() => new Promise((resolve) => (answer = resolve)))
    const result = new SupabaseAuth(sb).getSession()
    await vi.advanceTimersByTimeAsync(3100)
    answer({ data: { session: { user: { id: 'u9', email: null } } }, error: null })
    expect(await result).toEqual({ user: { id: 'u9', email: null } })
  })

  it('sign-out clears the offline copy', async () => {
    await cacheMembership('u1', { org: { id: 'o', name: 'n', created_by: 'u', created_at: 'x' }, role: 'owner' })
    const { sb } = fakeClient(async () => ({ data: { session: null }, error: null }))
    await new SupabaseAuth(sb).signOut()
    expect(await readCachedMembership('u1')).toBeUndefined()
  })

  it('sign-out removes the stored session and tells the listeners although supabase-js failed and fired nothing', async () => {
    // expired token + no connection: auth-js returns an error, keeps the stored session and emits no SIGNED_OUT
    storeSession()
    localStorage.setItem(`${KEY}-user`, JSON.stringify({ user: { id: 'u1' } }))
    localStorage.setItem('unrelated', 'keep')
    const signOut = vi.fn(async () => ({ error: { name: 'AuthRetryableFetchError' } }))
    const sb = { auth: { signOut, onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })) } } as unknown as SupabaseClient
    const auth = new SupabaseAuth(sb)
    const seen: unknown[] = []
    auth.onAuthStateChange((s) => seen.push(s))
    expect(readStoredUser()).toEqual(stored)
    await auth.signOut()
    expect(signOut).toHaveBeenCalled()
    expect(readStoredUser()).toBeNull()
    expect(localStorage.getItem(`${KEY}-user`)).toBeNull()
    expect(localStorage.getItem('unrelated')).toBe('keep')
    expect(seen).toEqual([null])
  })

  it('does not tell a listener twice when supabase-js already fired SIGNED_OUT', async () => {
    storeSession()
    let emit: (event: string, session: unknown) => void = () => undefined
    const sb = {
      auth: {
        signOut: vi.fn(async () => {
          emit('SIGNED_OUT', null)
          return { error: null }
        }),
        onAuthStateChange: (cb: typeof emit) => {
          emit = cb
          return { data: { subscription: { unsubscribe: vi.fn() } } }
        },
      },
    } as unknown as SupabaseClient
    const auth = new SupabaseAuth(sb)
    const seen: unknown[] = []
    auth.onAuthStateChange((s) => seen.push(s))
    await auth.signOut()
    expect(readStoredUser()).toBeNull()
    expect(seen).toEqual([null])
  })
})

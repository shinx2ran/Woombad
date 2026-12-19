// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { SupabaseAuth } from './supabaseAuth'

type Callback = (event: string, session: unknown) => void

function authWithEvents() {
  let emit: Callback = () => undefined
  const sb = {
    auth: {
      onAuthStateChange: (cb: Callback) => {
        emit = cb
        return { data: { subscription: { unsubscribe: () => undefined } } }
      },
    },
  } as unknown as SupabaseClient
  const seen: unknown[] = []
  new SupabaseAuth(sb).onAuthStateChange((s) => seen.push(s))
  return { emit: (event: string, session: unknown) => emit(event, session), seen }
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

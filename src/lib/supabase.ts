import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SLOW_SERVER_MESSAGE } from './networkError'
import { clearOfflineData } from './offline/userData'

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()

/** True when the build was given Supabase credentials; otherwise the app runs in local/demo mode. */
export const isSupabaseConfigured: boolean = Boolean(url && anonKey)

let client: SupabaseClient | null = null

/** Lazily created singleton. Throws if Supabase is not configured. */
export function getSupabase(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase belum dikonfigurasi (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY kosong).')
  }
  if (!client) {
    client = createClient(url!, anonKey!, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      global: { fetch: (input, init) => watchedFetch(input, init) },
      // SPEC 7.38: on a dropped signal supabase-js would repeat each read 3 times (7 s each) before saying so; the
      // screens' queries still try once more (react-query)
      db: { retry: false },
    })
  }
  return client
}

/**
 * How the last Supabase request went: 'unreachable' when it got no answer (no signal, or a paused project whose
 * reply the browser blocks), 'paused' when the project answered that it is paused. Used by screens that would
 * otherwise only spin or say "no connection" (AuthGate, ErrorScreen).
 */
export type ServerStatus = 'ok' | 'unreachable' | 'paused'

let serverStatus: ServerStatus = 'ok'
const statusListeners = new Set<() => void>()

function setServerStatus(next: ServerStatus): void {
  if (serverStatus === next) return
  serverStatus = next
  for (const listener of statusListeners) listener()
}

export function getServerStatus(): ServerStatus {
  return serverStatus
}

export function subscribeServerStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

/** Supabase answers 540 while a free project is paused (after 7 days without activity). */
const PROJECT_PAUSED = 540

/** How long a write, and an upload or an AI function, may wait for an answer (SPEC 7.38). */
export const WRITE_TIMEOUT_MS = 30_000
export const FILE_TIMEOUT_MS = 150_000
/**
 * How long a read of the data may wait for the server to start answering. A signal that takes requests and never answers
 * would otherwise keep the app on its start screen, with the copy of the data on the phone unused (SPEC 7.35).
 */
export const READ_TIMEOUT_MS = 12_000

/** reads of the data: the tables, and the membership the app starts with (an RPC, so a POST) */
const isRead = (method: string, url: string) => url.includes('/rest/v1/') && (method === 'GET' || method === 'HEAD' || url.includes('/rest/v1/rpc/ensure_membership'))

/** null = no limit of ours: the sign-in (supabase-js retries and locks around it itself), file downloads, preflights. */
function timeLimit(method: string, url: string): number | null {
  if (url.includes('/auth/v1/')) return null
  if (isRead(method, url)) return READ_TIMEOUT_MS
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null
  return url.includes('/storage/v1/') || url.includes('/functions/v1/') ? FILE_TIMEOUT_MS : WRITE_TIMEOUT_MS
}

/** `doFetch` given up on after `limit`: a hung write on a weak signal would keep "Simpan" spinning for good. */
async function fetchWithin(limit: number, read: boolean, input: RequestInfo | URL, init: RequestInit | undefined, doFetch: typeof fetch): Promise<Response> {
  const controller = new AbortController()
  const outer = init?.signal
  const forward = () => controller.abort(outer?.reason)
  if (outer?.aborted) forward()
  else outer?.addEventListener('abort', forward, { once: true })
  let late = false
  const timer = setTimeout(() => {
    late = true
    controller.abort()
  }, limit)
  try {
    return await doFetch(input, { ...init, signal: controller.signal })
  } catch (err) {
    // worded as a lost connection (isFetchFailure): an offline action queues the write and resends it by its id, and a
    // read is answered from the copy on the phone. ABORT_ERR: supabase-js must not try a given-up read again by itself
    if (late) throw Object.assign(new TypeError(`Failed to fetch: ${read ? 'read timed out' : SLOW_SERVER_MESSAGE}`), { code: 'ABORT_ERR' })
    throw err
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', forward)
  }
}

/**
 * The Supabase client's fetch: records whether the server answers. A paused project's 540 fails like a lost
 * connection, so supabase-js keeps the stored session (its unreadable body would otherwise sign this device out)
 * and screens show the connection message instead of "Unexpected end of JSON input".
 */
export async function watchedFetch(input: RequestInfo | URL, init?: RequestInit, doFetch: typeof fetch = fetch): Promise<Response> {
  let res: Response
  const request = typeof Request !== 'undefined' && input instanceof Request ? input : null
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
  const url = request ? request.url : String(input)
  const limit = timeLimit(method, url)
  try {
    res = limit === null ? await doFetch(input, init) : await fetchWithin(limit, isRead(method, url), input, init, doFetch)
  } catch (err) {
    const name = (err as { name?: unknown } | null)?.name
    if (name !== 'AbortError' && name !== 'TimeoutError') setServerStatus('unreachable')
    throw err
  }
  if (res.status === PROJECT_PAUSED) {
    setServerStatus('paused')
    throw new TypeError('Failed to fetch: Supabase project paused (HTTP 540)')
  }
  setServerStatus('ok')
  return res
}

const SESSION_KEY_RE = /^sb-.+-auth-token$/

/** A signed-in session is stored on this device (it may still need a refresh from the server). */
export function hasStoredSession(): boolean {
  try {
    return Object.keys(globalThis.localStorage).some((key) => SESSION_KEY_RE.test(key))
  } catch {
    return false
  }
}

const SIGN_OUT_WAIT_MS = 3000

/**
 * Removes every supabase-js session key of this device (the session, and the user / code-verifier keys next to it).
 * supabase-js leaves them when its sign-out cannot reach the server with an expired token, so the app calls this
 * after every sign-out (SPEC 7.35).
 */
export function removeStoredSessionKeys(): void {
  try {
    const storage = globalThis.localStorage
    for (const key of Object.keys(storage)) if (/^sb-.+-auth-token/.test(key)) storage.removeItem(key)
  } catch {
    /* storage blocked: nothing stored either */
  }
}

/**
 * Sign out on this device only, also when the server cannot be reached (no signal, paused project): after a short
 * wait the stored session is removed anyway. Needs no React providers (used by the error screen).
 */
export async function signOutThisDevice(sb?: Pick<SupabaseClient, 'auth'>): Promise<void> {
  if (!sb && !isSupabaseConfigured) return
  try {
    const signOut = (sb ?? getSupabase()).auth.signOut({ scope: 'local' })
    await Promise.race([signOut, new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS))])
  } catch {
    /* removed below */
  }
  removeStoredSessionKeys()
  // the copy of the data on this device goes with the session (SPEC 7.35)
  await clearOfflineData()
}

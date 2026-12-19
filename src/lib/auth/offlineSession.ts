import type { AuthSession, AuthUser } from './types'

const SESSION_KEY_RE = /^sb-.+-auth-token$/

/** How long getSession waits for supabase-js before it checks whether the server is simply not there. */
export const OFFLINE_SESSION_WAIT_MS = 3000

/**
 * The user of the session supabase-js keeps in localStorage (id and email only; no token is read or reused). Null when
 * nothing is stored or it cannot be read.
 */
export function readStoredUser(storage: Pick<Storage, 'length' | 'key' | 'getItem'> | undefined = globalThis.localStorage): AuthUser | null {
  try {
    if (!storage) return null
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key || !SESSION_KEY_RE.test(key)) continue
      const stored = JSON.parse(storage.getItem(key) ?? 'null') as { user?: { id?: unknown; email?: unknown } } | null
      // a client with split user storage keeps the user next to the session instead of in it
      const user = stored?.user ?? (JSON.parse(storage.getItem(`${key}-user`) ?? 'null') as { user?: { id?: unknown; email?: unknown } } | null)?.user
      if (user && typeof user.id === 'string' && user.id) return { id: user.id, email: typeof user.email === 'string' ? user.email : null }
    }
  } catch {
    /* unreadable: no stored session to fall back to */
  }
  return null
}

export interface SessionOutcome {
  /** what supabase-js returned */
  session: AuthSession | null
  /** the error supabase-js returned with a missing session (it never throws for this) */
  error: { name?: string } | null | undefined
  /** the user kept on this device, if any */
  stored: AuthUser | null
  /** the browser says there is no connection */
  browserOffline: boolean
}

/**
 * SPEC 7.35: supabase-js yields no session when the access token has expired and the refresh request got no answer,
 * although the stored session is fine and works again once the server answers. The stored user opens the app only
 * then: the server did not answer (a failed fetch, or the browser is offline). When the server DID answer that the
 * session is invalid, supabase-js removes it, so nothing is stored and the login screen shows as before.
 */
export function decideSession({ session, error, stored, browserOffline }: SessionOutcome): AuthSession | null {
  if (session) return session
  if (!stored) return null
  if (browserOffline || error?.name === 'AuthRetryableFetchError') return { user: stored }
  return null
}

export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

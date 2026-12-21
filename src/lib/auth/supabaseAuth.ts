import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { authErrorMessage } from './authErrors'
import { getServerStatus, removeStoredSessionKeys } from '../supabase'
import { clearOfflineData, clearOfflineDataUnlessPending } from '../offline/userData'
import { OFFLINE_SESSION_WAIT_MS, decideSession, isBrowserOffline, readStoredUser } from './offlineSession'
import type { AuthListener, AuthService, AuthSession } from './types'

function toSession(s: Session | null): AuthSession | null {
  if (!s?.user) return null
  return { user: { id: s.user.id, email: s.user.email ?? null } }
}

/** One subscriber of onAuthStateChange, with what it was last told (so a sign-out is not announced twice). */
interface Subscriber {
  listener: AuthListener
  last: AuthSession | null | undefined
}

export class SupabaseAuth implements AuthService {
  readonly mode = 'supabase' as const
  private readonly sb: SupabaseClient
  private readonly subscribers = new Set<Subscriber>()
  constructor(sb: SupabaseClient) {
    this.sb = sb
  }

  async getSession(): Promise<AuthSession | null> {
    const pending = this.sb.auth.getSession()
    // Without a connection supabase-js keeps retrying the token refresh for about 25 s before it answers.
    let timer: ReturnType<typeof setTimeout> | undefined
    const early = await Promise.race([
      pending,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), OFFLINE_SESSION_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
    if (!early) {
      // still waiting: when the server is not answering, open with the user kept on this device (SPEC 7.35)
      const stored = readStoredUser()
      if (stored && (isBrowserOffline() || getServerStatus() !== 'ok')) {
        void pending.catch(() => undefined)
        return { user: stored }
      }
    }
    const { data, error } = early ?? (await pending)
    return decideSession({ session: toSession(data.session), error, stored: readStoredUser(), browserOffline: isBrowserOffline() })
  }

  async signInWithPassword(email: string, password: string): Promise<AuthSession> {
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password })
    if (error) throw new Error(authErrorMessage(error, 'signIn'))
    const s = toSession(data.session)
    if (!s) throw new Error('Gagal masuk.')
    return s
  }

  async signUp(email: string, password: string): Promise<AuthSession | null> {
    const { data, error } = await this.sb.auth.signUp({ email, password })
    if (error) throw new Error(authErrorMessage(error, 'signUp'))
    return toSession(data.session)
  }

  async signOut(): Promise<void> {
    // this device only: signing out on the laptop must not end the session on the phone
    try {
      // offline with an expired token supabase-js first retries the refresh for about 25 s: do not keep "Keluar" waiting
      const signOut = this.sb.auth.signOut({ scope: 'local' })
      signOut.catch(() => undefined)
      await Promise.race([signOut, new Promise((resolve) => setTimeout(resolve, OFFLINE_SESSION_WAIT_MS))])
    } catch {
      /* the device is signed out below whatever supabase-js did */
    }
    // With an expired token and no connection supabase-js returns an error, keeps the stored session and fires no
    // SIGNED_OUT: without this the offline fallback would reopen the app as the user who just signed out (SPEC 7.35).
    removeStoredSessionKeys()
    // the copy of the data on this device goes with the session
    await clearOfflineData()
    // supabase-js may have fired SIGNED_OUT already: a subscriber that heard "no session" is not told again
    for (const sub of [...this.subscribers]) if (sub.last !== null) this.deliver(sub, null)
  }

  /** Tells a subscriber the session and remembers it. */
  private deliver(sub: Subscriber, session: AuthSession | null): void {
    sub.last = session
    sub.listener(session)
  }

  async sendPasswordReset(email: string): Promise<void> {
    const { error } = await this.sb.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}${import.meta.env.BASE_URL}reset-sandi`,
    })
    if (error) throw new Error(authErrorMessage(error, 'reset'))
  }

  async updatePassword(newPassword: string): Promise<void> {
    const { error } = await this.sb.auth.updateUser({ password: newPassword })
    if (error) throw new Error(authErrorMessage(error, 'updatePassword'))
  }

  onAuthStateChange(listener: AuthListener): () => void {
    const sub: Subscriber = { listener, last: undefined }
    this.subscribers.add(sub)
    const { data } = this.sb.auth.onAuthStateChange((event, session) => {
      // A sign-out nobody asked for (the server ended the session) keeps the copy and the queue while records are
      // waiting to be sent; an explicit one (signOut, signOutThisDevice) clears everything itself (SPEC 7.35, phase 2).
      if (event === 'SIGNED_OUT') void clearOfflineDataUnlessPending()
      // supabase-js reports "no session" at start when the token refresh got no answer; the session is still on the
      // device, so the app stays open with the stored user, as getSession decided (SPEC 7.35)
      if (event === 'INITIAL_SESSION' && !session && (isBrowserOffline() || getServerStatus() !== 'ok')) {
        const stored = readStoredUser()
        if (stored) return this.deliver(sub, { user: stored })
      }
      this.deliver(sub, toSession(session))
    })
    return () => {
      this.subscribers.delete(sub)
      data.subscription.unsubscribe()
    }
  }
}

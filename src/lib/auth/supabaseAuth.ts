import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { authErrorMessage } from './authErrors'
import { getServerStatus } from '../supabase'
import { clearOfflineData } from '../offline/userData'
import { OFFLINE_SESSION_WAIT_MS, decideSession, isBrowserOffline, readStoredUser } from './offlineSession'
import type { AuthListener, AuthService, AuthSession } from './types'

function toSession(s: Session | null): AuthSession | null {
  if (!s?.user) return null
  return { user: { id: s.user.id, email: s.user.email ?? null } }
}

export class SupabaseAuth implements AuthService {
  readonly mode = 'supabase' as const
  private readonly sb: SupabaseClient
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
      await this.sb.auth.signOut({ scope: 'local' })
    } finally {
      // the copy of the data on this device goes with the session (SPEC 7.35)
      await clearOfflineData()
    }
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
    const { data } = this.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') void clearOfflineData()
      // supabase-js reports "no session" at start when the token refresh got no answer; the session is still on the
      // device, so the app stays open with the stored user, as getSession decided (SPEC 7.35)
      if (event === 'INITIAL_SESSION' && !session && (isBrowserOffline() || getServerStatus() !== 'ok')) {
        const stored = readStoredUser()
        if (stored) return listener({ user: stored })
      }
      listener(toSession(session))
    })
    return () => data.subscription.unsubscribe()
  }
}

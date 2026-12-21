/**
 * Default deny for actions that write (SPEC 7.35, phase 2). Only the routine records may be queued while there is no
 * connection (payments, expenses, new tenants and leases, ...); every other action calls `requireOnline(repo)` as its
 * FIRST line, before any read or write, so a multi-step action (check-out, void, move room, ...) can never end half-way:
 * the refusal comes at once or not at all. Needs no providers; Mode Demo (LocalRepo) and any repo without an offline
 * copy pass straight through.
 */
import { runOnlineOnly } from './actionGroup'
import { OfflineRefusedError } from './outbox'

/** What OfflineRepo offers: throws OfflineRefusedError when the action cannot go to the server right now. */
interface OnlineGate {
  assertOnline(): Promise<void>
}

const hasGate = (value: unknown): value is OnlineGate => typeof (value as Partial<OnlineGate> | null)?.assertOnline === 'function'

/**
 * Refuses (throws OfflineRefusedError) when the browser is offline, the last request to the server got no answer, or
 * earlier records still wait in the outbox. `repo` is the org repo (`useRepo()`) or the raw repo.
 */
export async function requireOnline(repo: object | null | undefined): Promise<void> {
  if (!repo) return
  const base = 'raw' in repo ? (repo as { raw: unknown }).raw : repo
  if (hasGate(base)) await base.assertOnline()
}

/**
 * `requireOnline` plus a scope in which nothing is queued: for a multi-step action that must be sent to the server
 * as a whole. When the connection drops after its first write, the next write throws the network error instead of
 * joining the outbox, so the action is never half-queued (SPEC 7.35.4).
 */
export async function onlineOnly<T>(repo: object | null | undefined, fn: () => Promise<T>): Promise<T> {
  await requireOnline(repo)
  return runOnlineOnly(fn)
}

export function isOfflineRefusal(err: unknown): err is OfflineRefusedError {
  return err instanceof OfflineRefusedError
}

/**
 * Text for "saved, but the photo did not go": a refusal because of no connection (or waiting records) says so and where
 * to add the photo later; any other error keeps its own words.
 */
export function photoFailureDetail(err: unknown): string {
  if (err instanceof OfflineRefusedError) {
    return err.reason === 'offline' ? 'tidak ada koneksi internet. Tambahkan fotonya nanti saat online' : 'masih ada catatan yang belum terkirim. Tambahkan fotonya nanti'
  }
  return err instanceof Error ? err.message : 'kesalahan tak dikenal'
}

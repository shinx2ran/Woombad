/**
 * The sender for one signed-in organisation, with what the app does around it (SPEC 7.35, phase 2): after a run that
 * emptied the queue every query is read again (the screens show the server's truth, not the overlay), and a short
 * note says what happened. Framework free: the provider passes its query client and toast.
 */
import { checkProof } from '../../features/proof/checkProof'
import { recheckPendingProofs } from '../../features/proof/recheckProofs'
import type { OfflineRepo } from '../repo/offlineRepo'
import { startMirrorRefresh } from './refresh'
import { getSyncState, onSynced, subscribeSync, type RenumberedInvoice } from './sync'

export const ALL_SENT_MESSAGE = 'Semua catatan offline sudah terkirim.'

/** "Nomor tagihan diubah (sudah dipakai di perangkat lain): INV-A → INV-B, ..." */
export function renumberedMessage(changed: readonly RenumberedInvoice[]): string {
  return `Nomor tagihan diubah karena sudah dipakai di perangkat lain: ${changed.map((c) => `${c.from} → ${c.to}`).join(', ')}.`
}

export interface SyncSessionHooks {
  /** read every query again */
  invalidateAll: () => void
  notify: (message: string, kind: 'success' | 'info', durationMs?: number) => void
}

/** Starts the sender for `orgId`; returns the function that stops it and every listener. */
export function startSyncSession(base: OfflineRepo, orgId: string, hooks: SyncSessionHooks): () => void {
  // subscribe before the sender starts, so a very fast first run is seen too
  const offSynced = onSynced(() => hooks.invalidateAll())
  let seen = getSyncState().lastResult
  const offState = subscribeSync(() => {
    const { lastResult, renumbered } = getSyncState()
    if (lastResult === seen) return
    seen = lastResult
    // only a run that delivered something and left nothing behind: an idle or interrupted run says nothing
    if (lastResult?.outcome !== 'done' || lastResult.sent === 0) return
    hooks.notify(ALL_SENT_MESSAGE, 'success')
    if (renumbered.length > 0) hooks.notify(renumberedMessage(renumbered), 'info', 12_000)
  })
  const stop = base.startSync(orgId, {
    onProofDelivered: (org, path) => void checkProof(org, path).then(() => hooks.invalidateAll()),
  })
  // photos still 'pending' (the check could not be done at the time) are asked about again with the app's refreshes
  const stopRecheck = startMirrorRefresh(() => recheckPendingProofs(base, orgId, hooks.invalidateAll))
  return () => {
    stop()
    stopRecheck()
    offSynced()
    offState()
  }
}

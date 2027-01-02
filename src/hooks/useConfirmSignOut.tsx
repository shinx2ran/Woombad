import { useState, type ReactNode } from 'react'
import { SignOutDialog } from '../components/SignOutDialog'
import { useSimpleUi } from '../components/ui/simpleUi'
import { countUnsent, useUnsentCount } from './useOfflineQueue'

/**
 * For a "Keluar" button that signs out at once: `request()` signs out straight away when nothing is unsent, and asks
 * first (`dialog`) when something is. `enabled` false (Mode Demo) never looks at the queue. A "Hanya input" member is
 * always asked (SPEC 7.38): one mis-tap would leave them at a sign-in page they may not get past.
 */
export function useConfirmSignOut(enabled: boolean, signOut: () => Promise<void> | void): { request: () => Promise<void>; dialog: ReactNode } {
  const { simple } = useSimpleUi()
  const unsent = useUnsentCount(enabled)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const run = async () => {
    setBusy(true)
    try {
      await signOut()
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }
  const request = async () => {
    // read the stored queue now: the count on screen may not have loaded yet
    if (simple || (enabled && (await countUnsent()) > 0)) setOpen(true)
    else await run()
  }
  return { request, dialog: <SignOutDialog open={open} unsent={unsent} onClose={() => setOpen(false)} onConfirm={() => void run()} loading={busy} /> }
}

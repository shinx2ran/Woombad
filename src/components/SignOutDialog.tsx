import { unsentSignOutMessage } from '../lib/offline/signOutMessage'
import { ConfirmDialog } from './ui'

/**
 * The sign-out question. Without unsent records it is the plain "Keluar dari akun?"; with them the records are named
 * and the button says what it does ("Keluar dan hapus"): signing out clears the copy and the queue on this device.
 */
export function SignOutDialog({
  open,
  unsent,
  onClose,
  onConfirm,
  loading,
}: {
  open: boolean
  unsent: number
  onClose: () => void
  onConfirm: () => void
  loading?: boolean
}) {
  const warn = unsent > 0
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={onConfirm}
      loading={loading}
      title="Keluar dari akun?"
      message={warn ? unsentSignOutMessage(unsent) : 'Anda perlu masuk lagi untuk membuka aplikasi.'}
      confirmLabel={warn ? 'Keluar dan hapus' : 'Keluar'}
      cancelLabel="Batal"
      danger={warn}
    />
  )
}

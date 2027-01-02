import { unsentSignOutMessage } from '../lib/offline/signOutMessage'
import { ConfirmDialog, useSimpleUi } from './ui'

/**
 * The sign-out question. Without unsent records it is the plain "Keluar dari akun?"; with them the records are named
 * and the button says what it does ("Keluar dan hapus"): signing out clears the copy and the queue on this device.
 * A "Hanya input" member (SPEC 7.38) gets the way back as the big button, and with unsent records no way to sign out:
 * those records can be money that is written down nowhere else.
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
  const { simple } = useSimpleUi()
  if (simple && warn) {
    return (
      <ConfirmDialog
        open={open}
        onClose={onClose}
        onConfirm={onClose}
        title="Jangan keluar dulu"
        message={`Ada ${unsent} catatan yang belum terkirim. Tunggu sampai ada sinyal, atau tunjukkan HP ini ke pemilik.`}
        confirmLabel="Jangan keluar"
        cancelLabel={null}
        danger={false}
      />
    )
  }
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={onConfirm}
      loading={loading}
      title="Keluar dari akun?"
      message={warn ? unsentSignOutMessage(unsent) : 'Anda perlu masuk lagi untuk membuka aplikasi.'}
      confirmLabel={warn ? 'Keluar dan hapus' : 'Keluar'}
      cancelLabel={simple ? 'Jangan keluar' : 'Batal'}
      // for her signing out is the dangerous answer also with nothing unsent: she may not get back in by herself
      danger={warn || simple}
    />
  )
}

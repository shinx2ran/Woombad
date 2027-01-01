/**
 * SPEC 7.38, on the first screen of a "Hanya input" member: one large card about a check-in that did not finish
 * (checkinRecovery.ts). One at a time, the most urgent first.
 */
import { useEffect, useState } from 'react'
import { ConfirmDialog } from '../../components/ui/Modal'
import { listDrafts, removeDraft } from '../../lib/formDraft'
import { formatRupiah } from '../../lib/format'
import type { Invoice, Lease, Payment, Room, Tenant, WaitlistEntry } from '../../types/db'
import {
  checkInDraftKey,
  checkInDraftPrefix,
  checkInNotices,
  checkInSavingKey,
  checkInSavingPrefix,
  paymentDraftPrefix,
  SAVING_MAX_AGE_MS,
  waitlistDraftPrefix,
  type PaymentDraft,
  type SavingCheckIn,
} from './checkinRecovery'

const MAIN = 'min-h-16 w-full rounded-xl bg-brand-800 px-4 text-xl font-semibold text-white'
const SMALL = 'min-h-14 self-end rounded-lg border-2 border-slate-600 bg-white px-4 text-lg font-semibold text-slate-900'

export function CheckInNoticeCard({
  orgId,
  rooms,
  leases,
  invoices,
  payments,
  taken,
  onResume,
  onOpenStay,
  entries,
  tenants,
  onResumeEntry,
  onResumePayment,
}: {
  orgId: string
  rooms: readonly Room[]
  leases: readonly Lease[]
  invoices: readonly Invoice[]
  payments: readonly Payment[]
  taken: (room: Room) => boolean
  onResume: (room: Room) => void
  onOpenStay: (leaseId: string) => void
  entries: readonly WaitlistEntry[]
  tenants: readonly Tenant[]
  onResumeEntry: (entryId: string) => void
  onResumePayment: (leaseId: string) => void
}) {
  const [asking, setAsking] = useState(false)
  const [, setRound] = useState(0)
  const saving = listDrafts<SavingCheckIn>(checkInSavingPrefix(orgId), SAVING_MAX_AGE_MS)
  const { notices, complete } = checkInNotices({
    rooms,
    leases,
    invoices,
    payments,
    taken,
    saving,
    drafts: listDrafts(checkInDraftPrefix(orgId)),
    paymentDrafts: listDrafts<PaymentDraft>(paymentDraftPrefix(orgId)),
    waitlistDrafts: listDrafts<{ roomId?: string }>(waitlistDraftPrefix(orgId)),
    entries,
    tenants,
  })

  // everything of that save is there after all: its note goes, and so does the form kept for it
  const done = complete.join(',')
  useEffect(() => {
    for (const roomId of done ? done.split(',') : []) {
      removeDraft(checkInSavingKey(orgId, roomId))
      removeDraft(checkInDraftKey(orgId, roomId))
    }
  }, [done, orgId])

  const notice = notices[0]
  if (!notice) return null
  const room = rooms.find((r) => r.id === notice.roomId)
  const close = () => {
    setAsking(false)
    removeDraft(checkInSavingKey(orgId, notice.roomId))
    // a stay that exists has no use for the form kept for its room
    if (notice.kind === 'unpaid') removeDraft(checkInDraftKey(orgId, notice.roomId))
    setRound((r) => r + 1)
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border-2 border-amber-700 bg-amber-50 p-4 text-lg text-slate-900" data-testid="checkin-notice" data-kind={notice.kind}>
      {notice.kind === 'draft' ? (
        <p className="text-xl font-bold">Check-in kamar {notice.roomName} belum disimpan.</p>
      ) : notice.kind === 'waitlist' ? (
        <p className="text-xl font-bold">
          Check-in {notice.tenantName} dari daftar tunggu ke kamar {notice.roomName} belum disimpan.
        </p>
      ) : notice.kind === 'payment' ? (
        <p className="text-xl font-bold">
          Pembayaran kamar {notice.roomName}
          {notice.tenantName && ` atas nama ${notice.tenantName}`} belum disimpan.
        </p>
      ) : notice.kind === 'interrupted' ? (
        <p className="text-xl font-bold">
          Check-in kamar {notice.roomName} atas nama {notice.tenantName} terputus: belum tersimpan.
        </p>
      ) : (
        <>
          <p className="text-xl font-bold">
            Check-in kamar {notice.roomName} atas nama {notice.tenantName} tersimpan sebagian.
          </p>
          <p className="font-semibold">
            {notice.hasBill
              ? `Uang ${formatRupiah(notice.missing)} belum tercatat. Buka sewanya, lalu catat uangnya.`
              : 'Tagihannya belum dibuat. Beri tahu pemilik.'}
          </p>
        </>
      )}

      {notice.kind === 'unpaid' ? (
        <button type="button" className={MAIN} onClick={() => onOpenStay(notice.leaseId)}>
          Buka sewa kamar {notice.roomName}
        </button>
      ) : notice.kind === 'payment' ? (
        <button type="button" className={MAIN} onClick={() => onResumePayment(notice.leaseId)}>
          Lanjutkan pembayaran kamar {notice.roomName}
        </button>
      ) : notice.kind === 'waitlist' ? (
        <button type="button" className={MAIN} onClick={() => onResumeEntry(notice.entryId)}>
          Lanjutkan check-in kamar {notice.roomName}
        </button>
      ) : (
        room &&
        (notice.kind === 'draft' || notice.roomFree) && (
          <button type="button" className={MAIN} onClick={() => (notice.kind === 'interrupted' && notice.entryId ? onResumeEntry(notice.entryId) : onResume(room))}>
            {notice.kind === 'draft' ? `Lanjutkan check-in kamar ${notice.roomName}` : `Ulangi check-in kamar ${notice.roomName}`}
          </button>
        )
      )}
      {(notice.kind === 'unpaid' || notice.kind === 'interrupted') && (
        <button type="button" className={SMALL} onClick={() => setAsking(true)}>
          Tutup peringatan
        </button>
      )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={close}
        title="Tutup peringatan ini?"
        message="Tutup hanya kalau uangnya sudah tercatat atau pemilik sudah diberi tahu."
        confirmLabel="Tutup peringatan"
        cancelLabel="Jangan tutup"
      />
    </section>
  )
}

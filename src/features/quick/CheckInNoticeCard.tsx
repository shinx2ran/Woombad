/**
 * SPEC 7.38, on the first screen of a "Hanya input" member: one large card about a check-in that did not finish
 * (checkinRecovery.ts). One at a time, the most urgent first.
 */
import { useEffect, useState } from 'react'
import { ConfirmDialog } from '../../components/ui/Modal'
import { listDrafts, readDraft, removeDraft } from '../../lib/formDraft'
import { formatRupiah } from '../../lib/format'
import type { Expense, Invoice, Lease, Payment, Room, Tenant, WaitlistEntry } from '../../types/db'
import {
  checkInDraftKey,
  checkInDraftPrefix,
  checkInNotices,
  checkInSavingKey,
  checkInSavingPrefix,
  correctionNoteKey,
  correctionNotePrefix,
  expenseDraftKey,
  expenseDraftSaved,
  newEntryDraftKey,
  paymentDraftPrefix,
  SAVING_MAX_AGE_MS,
  sheetNoteKey,
  sheetNotePrefix,
  waitlistDraftPrefix,
  type CorrectionNote,
  type ExpenseKept,
  type PaymentDraft,
  type SavingCheckIn,
  type SheetNote,
} from './checkinRecovery'

const SHEET_NAME = { perpanjang: 'Bayar & perpanjang', biaya: 'Tambah biaya', jaminan: 'Terima uang jaminan', checkout: 'Check-out', koreksi: 'Ubah check-in' } as const
const MAIN = 'min-h-16 w-full rounded-xl bg-brand-800 px-4 py-2 text-xl font-semibold text-white'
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
  onResumeSheet,
  onResumeCorrection,
  onResumeNewEntry,
  expenses,
  onResumeExpense,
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
  onResumeSheet: (leaseId: string, sheet: SheetNote['kind']) => void
  onResumeCorrection: (leaseId: string) => void
  onResumeNewEntry: () => void
  /** undefined while they are being read */
  expenses: readonly Expense[] | undefined
  onResumeExpense: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [, setRound] = useState(0)
  const saving = listDrafts<SavingCheckIn>(checkInSavingPrefix(orgId), SAVING_MAX_AGE_MS)
  const newEntry = readDraft<{ form: { name: string } }>(newEntryDraftKey(orgId))
  const expense = readDraft<ExpenseKept>(expenseDraftKey(orgId))
  const expenseSaved = expense !== null && expenses !== undefined && expenseDraftSaved(expense, expenses)
  useEffect(() => {
    if (expenseSaved) removeDraft(expenseDraftKey(orgId))
  }, [expenseSaved, orgId])
  const { notices, complete, sheetsDone, correctionsDone } = checkInNotices({
    expense: expense && expenses !== undefined && !expenseSaved ? expense : null,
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
    sheets: listDrafts<SheetNote>(sheetNotePrefix(orgId), SAVING_MAX_AGE_MS),
    corrections: listDrafts<CorrectionNote>(correctionNotePrefix(orgId), SAVING_MAX_AGE_MS),
    newEntry: newEntry ? { name: newEntry.form.name.trim() } : null,
  })

  // nothing left to say about those sheets
  const dropped = sheetsDone.join(',')
  useEffect(() => {
    for (const leaseId of dropped ? dropped.split(',') : []) removeDraft(sheetNoteKey(orgId, leaseId))
  }, [dropped, orgId])
  const corrected = correctionsDone.join(',')
  useEffect(() => {
    for (const leaseId of corrected ? corrected.split(',') : []) removeDraft(correctionNoteKey(orgId, leaseId))
  }, [corrected, orgId])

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
    if (notice.kind === 'sheet') removeDraft(sheetNoteKey(orgId, notice.leaseId))
    else if (notice.kind === 'correction') removeDraft(correctionNoteKey(orgId, notice.leaseId))
    else removeDraft(checkInSavingKey(orgId, notice.roomId))
    // a stay that exists has no use for the form kept for its room
    if (notice.kind === 'unpaid') removeDraft(checkInDraftKey(orgId, notice.roomId))
    setRound((r) => r + 1)
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border-2 border-amber-700 bg-amber-50 p-4 text-lg text-slate-900" data-testid="checkin-notice" data-kind={notice.kind}>
      {notice.kind === 'expense' ? (
        <p className="text-xl font-bold break-words">
          Pengeluaran {notice.amount > 0 ? formatRupiah(notice.amount) : ''}
          {notice.description && ` "${notice.description}"`} belum disimpan.
        </p>
      ) : notice.kind === 'draft' ? (
        <p className="text-xl font-bold">Check-in kamar {notice.roomName} belum disimpan.</p>
      ) : notice.kind === 'waitlist' ? (
        <p className="text-xl font-bold">
          Check-in {notice.tenantName} dari daftar tunggu ke kamar {notice.roomName} belum disimpan.
        </p>
      ) : notice.kind === 'newEntry' ? (
        <p className="text-xl font-bold">Daftar tunggu {notice.tenantName || 'baru'} belum disimpan.</p>
      ) : notice.kind === 'sheet' ? (
        <>
          <p className="text-xl font-bold">
            {SHEET_NAME[notice.sheet]} kamar {notice.roomName}
            {notice.tenantName && ` atas nama ${notice.tenantName}`}{' '}
            {/* part of a check-out may be stored while the room still reads as taken */}
            {notice.billed ? 'tersimpan sebagian.' : notice.sheet === 'checkout' ? 'belum selesai disimpan.' : 'belum disimpan.'}
          </p>
          {notice.billed && <p className="font-semibold">Tagihannya sudah tersimpan, uangnya belum. Jangan buat lagi. Kalau uangnya sudah diterima, buka sewanya lalu tekan “Terima pembayaran”.</p>}
        </>
      ) : notice.kind === 'correction' ? (
        <>
          <p className="text-xl font-bold">
            Ubah check-in kamar {notice.roomName}
            {notice.tenantName && ` atas nama ${notice.tenantName}`} terputus. Mungkin baru sebagian tersimpan.
          </p>
          <p className="font-semibold break-words">Seharusnya: {notice.wanted.map((w) => `${w.label} ${w.to}`).join('; ')}. Buka lagi, lalu betulkan yang belum sama.</p>
        </>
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

      {notice.kind === 'unpaid' || (notice.kind === 'sheet' && notice.billed) ? (
        <button type="button" className={MAIN} onClick={() => onOpenStay(notice.leaseId)}>
          Buka sewa kamar {notice.roomName}
        </button>
      ) : notice.kind === 'payment' ? (
        <button type="button" className={MAIN} onClick={() => onResumePayment(notice.leaseId)}>
          Lanjutkan pembayaran kamar {notice.roomName}
        </button>
      ) : notice.kind === 'correction' ? (
        <button type="button" className={MAIN} onClick={() => onResumeCorrection(notice.leaseId)}>
          Buka lagi ubah check-in kamar {notice.roomName}
        </button>
      ) : notice.kind === 'sheet' ? (
        <button type="button" className={MAIN} onClick={() => onResumeSheet(notice.leaseId, notice.sheet)}>
          Lanjutkan {SHEET_NAME[notice.sheet].toLowerCase()} kamar {notice.roomName}
        </button>
      ) : notice.kind === 'expense' ? (
        <button type="button" className={MAIN} onClick={onResumeExpense}>
          Lanjutkan catat pengeluaran
        </button>
      ) : notice.kind === 'newEntry' ? (
        <button type="button" className={MAIN} onClick={onResumeNewEntry}>
          Lanjutkan daftar tunggu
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
      {(notice.kind === 'unpaid' || notice.kind === 'interrupted' || notice.kind === 'sheet' || notice.kind === 'correction') && (
        <button type="button" className={SMALL} onClick={() => setAsking(true)}>
          Tutup peringatan
        </button>
      )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={close}
        title="Tutup peringatan ini?"
        message={notice.kind === 'correction' ? 'Tutup hanya kalau semua angkanya sudah benar atau pemilik sudah diberi tahu.' : 'Tutup hanya kalau uangnya sudah tercatat atau pemilik sudah diberi tahu.'}
        confirmLabel="Tutup peringatan"
        cancelLabel="Jangan tutup"
      />
    </section>
  )
}

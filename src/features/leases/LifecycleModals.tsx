import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { clsx } from 'clsx'
import { CancelButton, Button, ConfirmBody, ConfirmFooter, DateShortcuts, Input, Modal, MoneyInput, Select, useSimpleUi, useToast } from '../../components/ui'
import { checkoutSentence, moveRoomSentence } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import type { AddonBilling, AddonCatalogItem, Expense, Invoice, Lease, LeaseAddon, Payment, PeriodType, Room } from '../../types/db'
import { ADDON_BILLINGS, ADDON_BILLING_LABEL, PERIOD_TYPES, PERIOD_TYPE_LABEL, PERIOD_UNIT_LABEL } from '../../types/db'
import { depositBalance, outstandingFor, paidAmountFor } from '../../domain/billing'
import { unusedPaidRent } from './moveCredit'
import { checkoutUnused } from './checkoutUnused'
import { unbilledAtCheckout } from './checkoutUnbilled'
import { isCancelledWithoutStay, plannedCheckoutOf } from '../../domain/occupancy'
import { formatCheckout, formatDate, formatRupiah, formatStay, todayISO } from '../../lib/format'
import {
  cancelledLeaseEndDate,
  futureInvoicesAtCheckout,
  openInvoicesSorted,
  moveBlockedByPlan,
  moveBookingNote,
  moveNextBooking,
  movePlanNote,
  moveRoomAvailability,
  moveRoomOptionLabel,
  roomAvailability,
  roomPriceFor,
  unrecordedRentRefunds,
  validateSettlement,
  MOVE_ROOM_HINT,
  type DepositSettlement,
  type RentRefund,
} from './leaseUtils'
import { DepositSettlementForm, PriceField, Row } from './components'
import { CheckoutPartialError, checkoutPartialText, errorDetail, type LeaseActions, type PartialDecision } from './useLeaseActions'
import { usePriceConfirm } from './usePriceConfirm'
import { PriceConfirm } from './PriceConfirm'
import { ProofPhotoField } from '../proof/ProofPhotoField'
import { PROOF_REQUIRED_MESSAGE, type Proof } from '../proof/proofUpload'
import { isMaybeSaved, keepUnsure, saveFailureText, UNSURE_SAVE_MESSAGE } from '../../lib/networkError'
import { CHECKOUT_TOO_FAR_MESSAGE, checkoutTooFar } from '../../lib/repo/types'
import { StayConfirm } from './StayConfirm'
import { useEntryDateConfirm } from './useEntryDateConfirm'

const emptySettlement = (held: number): DepositSettlement => ({ refund: Math.max(0, held), rent: 0, damage: 0, damageNotes: '' })

/** the deposit held changed while the sheet was filled: keep the deductions typed when they still fit, refund the rest */
const fitSettlement = (s: DepositSettlement, held: number): DepositSettlement =>
  s.rent + s.damage > 0 && s.rent + s.damage <= held ? { ...s, refund: held - s.rent - s.damage } : emptySettlement(held)

/**
 * Per partially-paid invoice: refund the DP (invoice closed at the paid amount + expense rent_refund) or forfeit it
 * (remaining -> discount, paid). Either way the invoice is closed, never voided (it has payments). SPEC 2b.4.
 */
function PartialDecisionList({
  invoices,
  payments,
  decisions,
  onChange,
}: {
  invoices: Invoice[]
  payments: Payment[]
  decisions: Record<string, PartialDecision>
  onChange: (next: Record<string, PartialDecision>) => void
}) {
  return (
    <>
      {invoices.map((inv) => {
        const paid = paidAmountFor(inv.id, payments)
        return (
          <div key={inv.id} className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <p className="font-medium text-amber-900">
              {inv.invoice_number} · {formatStay(inv.period_start, inv.period_end)} · dibayar {formatRupiah(paid)} dari {formatRupiah(inv.total_amount)}
            </p>
            <label className="flex items-start gap-2">
              <input type="radio" name={`dec-${inv.id}`} className="mt-0.5" checked={decisions[inv.id] === 'refund'} onChange={() => onChange({ ...decisions, [inv.id]: 'refund' })} />
              <span>
                <strong>Kembalikan {formatRupiah(paid)}</strong> ke penyewa (pengeluaran 'Pengembalian Sewa'), tagihan ditutup.
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name={`dec-${inv.id}`} className="mt-0.5" checked={decisions[inv.id] === 'forfeit'} onChange={() => onChange({ ...decisions, [inv.id]: 'forfeit' })} />
              <span>
                <strong>Anggap hangus</strong>: DP tetap pendapatan, sisa {formatRupiah(inv.total_amount - paid)} jadi diskon, tagihan lunas.
              </span>
            </label>
          </div>
        )
      })}
    </>
  )
}

/** Refunds an interrupted checkout/cancel already closed the invoice for but did not record; recorded on submit. */
function UnrecordedRefundsNote({ refunds }: { refunds: RentRefund[] }) {
  if (refunds.length === 0) return null
  return (
    <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      Pengembalian DP yang belum tercatat akan dicatat sebagai pengeluaran 'Pengembalian Sewa':{' '}
      {refunds.map((r) => `${r.invoice.invoice_number} (${formatRupiah(r.amount)})`).join(', ')}.
    </p>
  )
}

// ---------- checkout ----------

export interface CheckoutModalProps {
  open: boolean
  onClose: () => void
  lease: Lease
  invoices: Invoice[]
  payments: Payment[]
  expenses: Expense[]
  actions: LeaseActions
  /**
   * SPEC 7.15: open "Catat deposit diterima" (the lease page returns to this checkout afterwards). Without it the
   * warning about an agreed deposit that was never recorded as received only says where to record it.
   */
  onRecordDeposit?: () => void
  /**
   * SPEC 7.31: open "Biaya tambahan" (late check-out, damage); the lease page returns to this checkout afterwards, where
   * an unpaid charge is an open invoice the deposit can settle. Without it the button is not shown.
   */
  onAddCharge?: () => void
  /**
   * SPEC 7.38: the chat message this check-out came from says the deposit was not given back. The sheet starts on giving
   * all of it back, so for a "Hanya input" member a refund then waits for the tick
   */
  depositSaidKept?: boolean
  /** SPEC 7.22 (pindah & ganti jenis sewa): the day the sheet starts on instead of the plan / today */
  initialDate?: string
  /** called after a successful checkout with its date, before onClose */
  onDone?: (checkoutDate: string) => void
  /** a line above the sheet's fields: where this checkout sits in a longer flow (SPEC 7.24) */
  notice?: string
  /** for the sentence a "Hanya input" member reads before saving (SPEC 7.38) */
  roomName?: string
  tenantName?: string
}

/**
 * SPEC 2b.5: checkout date, void future unpaid invoices, decide per future partially-paid invoice (refund /
 * forfeit, so no receivable survives on an ended lease), settle the held deposit, status ended. The checkout date is
 * the day the tenant leaves: invoices starting ON that day count as future (SPEC 7.3, futureInvoicesAtCheckout). It
 * starts at the tenant's Rencana keluar when one is recorded (SPEC 7.8), else today. An agreed deposit that was never
 * recorded as received is pointed out above the settlement, which only returns what was received (SPEC 7.15).
 */
export function CheckoutModal({ open, onClose, lease, invoices, payments, expenses, actions, onRecordDeposit, onAddCharge, depositSaidKept, initialDate, onDone, notice, roomName, tenantName }: CheckoutModalProps) {
  const toast = useToast()
  const { simple, showSaved } = useSimpleUi()
  /** SPEC 7.38: the check-out in one sentence, for "Ubah" or "Simpan" */
  const [confirming, setConfirming] = useState(false)
  /** SPEC 7.38: the last save's failure, kept beside the button */
  const [failure, setFailure] = useState<string | null>(null)
  /** what earlier tries of this check-out already recorded (CheckoutPartialError) */
  const [savedBefore, setSavedBefore] = useState<string[]>([])
  /** a save was tried with a date that waits for its tick */
  const [dateTried, setDateTried] = useState(false)
  const lock = useSaveLock()
  const balance = useMemo(() => depositBalance(lease, payments, expenses), [lease, payments, expenses])
  const planned = plannedCheckoutOf(lease)
  const [date, setDate] = useState(initialDate ?? planned ?? todayISO())
  const [decisions, setDecisions] = useState<Record<string, PartialDecision>>({})
  const [settlement, setSettlement] = useState<DepositSettlement>(emptySettlement(balance.held))
  const [saving, setSaving] = useState(false)
  /** SPEC 7.36: the proof photo of what is taken from the deposit (those are payments too) */
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoMissing, setPhotoMissing] = useState(false)
  /** SPEC 7.15: the sheet closes for "Catat deposit diterima" and comes back: keep what was typed */
  const resumeRef = useRef(false)
  /** the same, for the sheet itself: "Kembali" after the round trip still asks before the values are dropped */
  const [detoured, setDetoured] = useState(false)
  const leaveFor = (other: () => void) => {
    resumeRef.current = true
    setDetoured(true)
    other()
  }

  useEffect(() => {
    if (!open) return
    setConfirming(false)
    setDetoured(false)
    if (resumeRef.current) {
      resumeRef.current = false
      setSettlement((s) => fitSettlement(s, balance.held))
      return
    }
    setDate(initialDate ?? planned ?? todayISO())
    setDecisions({})
    setPhoto(null)
    setPhotoMissing(false)
    setSettlement(emptySettlement(balance.held))
    setFailure(null)
    setSavedBefore([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // after a failed try the tables are read again: what it already gave back or deducted is no longer held
  useEffect(() => {
    if (failure !== null) setSettlement((s) => (s.refund + s.rent + s.damage === balance.held ? s : fitSettlement(s, balance.held)))
  }, [balance.held, failure])

  const future = useMemo(() => futureInvoicesAtCheckout(lease.id, invoices, payments, date), [lease.id, invoices, payments, date])
  const unrecorded = useMemo(() => unrecordedRentRefunds(lease.id, invoices, payments, expenses), [lease.id, invoices, payments, expenses])
  const paidAhead = future.paid.filter((i) => !unrecorded.some((r) => r.invoice.id === i.id))
  // SPEC 7.33.10: paid nights this check-out date leaves unused (information only); the paid-ahead note below keeps only
  // the invoices this count does not already state
  const unused = checkoutUnused(lease.id, invoices, payments, date, paidAhead, new Set(unrecorded.map((r) => r.invoice.id)))
  const open_ = useMemo(() => {
    const closedIds = new Set([...future.toVoid, ...future.partial].map((i) => i.id))
    return openInvoicesSorted(lease.id, invoices, payments).filter((i) => !closedIds.has(i.id))
  }, [lease.id, invoices, payments, future])
  const rentCapacity = open_.reduce((s, i) => s + outstandingFor(i, payments), 0)
  const settlementError = balance.held > 0 ? validateSettlement(settlement, balance.held, rentCapacity) : null
  const dateError = !date ? 'Tanggal checkout wajib diisi.' : date < lease.start_date ? 'Tanggal checkout tidak boleh sebelum tanggal mulai sewa.' : simple && checkoutTooFar(date, todayISO()) ? CHECKOUT_TOO_FAR_MESSAGE : null
  const missing = future.partial.some((i) => !decisions[i.id])
  // SPEC 7.38: a guest who stayed on after his last bill: after the check-out nobody would ask for those nights
  const unbilled = dateError ? null : unbilledAtCheckout(lease.id, invoices, date)
  const notGivenBack =
    depositSaidKept && balance.held > 0 && settlement.refund > 0
      ? `Di pesan tertulis uang jaminan belum dikembalikan, tetapi di sini ${formatRupiah(settlement.refund)} dicatat sudah dikembalikan. Simpan hanya kalau uangnya sudah diberikan ke penyewa.`
      : null
  const dateCheck = useEntryDateConfirm('check-out', dateError ? '' : date, [unbilled?.text ?? null, notGivenBack])
  // Invoices after the checkout date must be voided or settled, which only owners/admins may do (SPEC 6.2).
  const needsAdmin = !actions.canEditInvoices && (future.toVoid.length > 0 || future.partial.length > 0)

  const takesDeposit = balance.held > 0 && (settlement.rent > 0 || settlement.damage > 0)
  // SPEC 7.38: for a "Hanya input" member the refund follows a deduction as it is typed: she never works out the rest
  const changeSettlement = (next: DepositSettlement) => {
    const deducted = next.rent !== settlement.rent || next.damage !== settlement.damage
    setSettlement(simple && deducted && next.refund === settlement.refund ? { ...next, refund: Math.max(0, balance.held - next.rent - next.damage) } : next)
  }
  // SPEC 7.38: what keeps "Selesaikan checkout" off stands beside it, not only somewhere above
  const blocked =
    dateError ??
    (missing
      ? 'Pilih dulu untuk tagihan yang sudah dibayar sebagian: dikembalikan atau hangus.'
      : needsAdmin
        ? 'Ada tagihan sesudah tanggal check-out. Hanya pemilik/admin yang bisa menyelesaikannya: beri tahu pemilik.'
        : settlementError)
  const submit = async (confirmed = false) => {
    if (dateError || settlementError || missing || needsAdmin) return setConfirming(false)
    if (!dateCheck.ok) {
      setConfirming(false)
      setDateTried(true)
      dateCheck.focus()
      return
    }
    if (takesDeposit && actions.proofRequired && !photo) {
      setConfirming(false)
      setPhotoMissing(true)
      return
    }
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    try {
      const save = (proof?: Proof) =>
        actions.checkout({
          lease,
          checkoutDate: date,
          invoices,
          payments,
          settlement: balance.held > 0 ? settlement : emptySettlement(0),
          partialDecisions: decisions,
          ...(proof ? { proof } : {}),
        })
      await (takesDeposit && photo ? actions.withProof('Check-out', photo, save) : save())
      if (simple) showSaved(`Check-out kamar ${roomName ?? ''}${tenantName ? `, atas nama ${tenantName},` : ''} tanggal ${formatDate(date)} sudah tersimpan.`)
      else toast.success('Checkout dicatat. Sewa selesai.')
      onDone?.(date)
      onClose()
    } catch (err) {
      const partly = err instanceof CheckoutPartialError ? err : null
      const saved = [...savedBefore, ...(partly?.saved ?? [])]
      // SPEC 7.38.2: a write was sent and its answer got lost: never "belum tersimpan"
      const unsure = isMaybeSaved(err)
      const message =
        saved.length > 0 ? checkoutPartialText(saved, partly?.detail ?? errorDetail(err), unsure) : unsure ? UNSURE_SAVE_MESSAGE : err instanceof Error ? err.message : 'Gagal mencatat checkout.'
      if (partly) {
        setSavedBefore(saved)
        setSettlement(partly.rest)
      }
      toast.error(message)
      setFailure(keepUnsure(failure, saved.length > 0 || unsure ? message : saveFailureText(message), err))
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : onClose}
      detoured={detoured}
      // SPEC 7.38: her sheet names the room and the person: a wrong card tapped is seen here
      title={confirming ? 'Sudah benar?' : simple ? ['Check-out', roomName && `Kamar ${roomName}`, tenantName].filter(Boolean).join(' · ') : 'Checkout penyewa'}
      alert={simple && !confirming ? (failure ?? (blocked ? `Belum bisa diselesaikan: ${blocked}` : undefined)) : undefined}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />
        ) : (
          <>
            <CancelButton onClick={onClose}>
              Batal
            </CancelButton>
            <Button onClick={() => void submit()} loading={saving} disabled={Boolean(dateError || settlementError) || missing || needsAdmin}>
              Selesaikan checkout
            </Button>
          </>
        )
      }
    >
      {confirming ? (
        <ConfirmBody
          sentence={checkoutSentence({
            room: roomName ?? '',
            tenant: tenantName,
            checkoutDate: date,
            held: Math.max(0, balance.held),
            refund: settlement.refund,
            rent: settlement.rent,
            damage: settlement.damage,
            owed: Math.max(0, rentCapacity - settlement.rent),
            unbilledNights: unbilled?.nights,
            savedBefore,
          })}
        />
      ) : (
      <div className="space-y-4">
        {notice && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900" data-testid="checkout-notice">
            {notice}
          </p>
        )}
        <Input
          label="Tanggal checkout"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          required
          error={dateError ?? undefined}
          hint={
            planned && date === planned
              ? 'Sesuai rencana keluar penyewa. Hari penyewa keluar kamar; malam itu tidak ditagih lagi.'
              : 'Hari penyewa keluar kamar; malam itu tidak ditagih lagi.'
          }
        />
        <DateShortcuts value={date} onPick={setDate} tomorrow />
        <StayConfirm state={dateCheck} showError={dateTried} />
        {unbilled && !simple && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="checkout-unbilled">
            {unbilled.text}
          </p>
        )}
        <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
          <Row label="Check-out menjadi" value={formatDate(date)} />
          <Row label="Tagihan dibatalkan (mulai hari checkout atau sesudahnya)" value={future.toVoid.length} />
          {future.partial.length > 0 && <Row label="Tagihan DP sejak hari checkout → perlu keputusan" value={future.partial.length} />}
          <Row label="Sisa tagihan sebelum checkout tetap piutang" value={formatRupiah(rentCapacity)} strong />
        </div>
        {onAddCharge && (
          <Button
            variant="secondary"
            fullWidth
            // the label wraps on a phone instead of running out of the button
            className="h-auto min-h-10 py-2 text-center"
            onClick={() => leaveFor(onAddCharge)}
          >
            Tambah biaya tambahan (late checkout, kerusakan)
          </Button>
        )}
        {needsAdmin && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="checkout-needs-admin">
            Ada tagihan untuk periode mulai hari checkout atau sesudahnya yang harus dibatalkan. Hanya pemilik/admin yang dapat membatalkan tagihan:
            minta mereka melakukan checkout ini.
          </p>
        )}
        {future.toVoid.length > 0 && (
          <p className="text-xs text-slate-500">
            Dibatalkan: {future.toVoid.map((i) => `${i.invoice_number} (${formatDate(i.period_start)})`).join(', ')}.
          </p>
        )}
        {future.partial.length > 0 && (
          <p className="text-xs text-amber-800">
            Tagihan berikut sudah dibayar sebagian untuk periode yang mulai <strong>pada atau setelah</strong> tanggal checkout. Pilih penyelesaiannya agar tidak ada piutang yang tersisa pada sewa yang sudah selesai.
          </p>
        )}
        {!needsAdmin && <PartialDecisionList invoices={future.partial} payments={payments} decisions={decisions} onChange={setDecisions} />}
        {unused.text && !dateError && (
          <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900" data-testid="checkout-unused">
            {unused.text}
          </p>
        )}
        {unused.otherPaidAhead.length > 0 && (
          <p className="text-xs text-slate-500">
            Sudah lunas untuk periode sejak hari checkout: {unused.otherPaidAhead.map((i) => `${i.invoice_number} (${formatStay(i.period_start, i.period_end)})`).join(', ')}. Bila uangnya
            dikembalikan, catat sebagai pengeluaran 'Pengembalian Sewa' pada sewa ini.
          </p>
        )}
        <UnrecordedRefundsNote refunds={unrecorded} />
        {balance.shortfall > 0 && (
          <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="checkout-deposit-shortfall">
            <p>
              <strong>
                Deposit disepakati {formatRupiah(balance.agreed)}, tercatat diterima {formatRupiah(balance.received)}.
              </strong>{' '}
              Pengembalian di bawah hanya menghitung deposit yang tercatat diterima. Bila uang jaminannya memang sudah dipegang, catat dulu
              {onRecordDeposit ? '.' : ' lewat Lainnya → Catat deposit diterima.'}
            </p>
            {onRecordDeposit && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => leaveFor(onRecordDeposit)}
              >
                Catat deposit diterima
              </Button>
            )}
          </div>
        )}
        <DepositSettlementForm balance={balance} value={settlement} onChange={changeSettlement} rentCapacity={rentCapacity} error={settlementError} />
        {takesDeposit && <ProofPhotoField value={photo} onChange={setPhoto} required={actions.proofRequired} error={photoMissing ? PROOF_REQUIRED_MESSAGE : undefined} />}
      </div>
      )}
    </Modal>
  )
}

// ---------- cancel ----------

export type CancelLeaseModalProps = CheckoutModalProps

/** SPEC 2b.4: void unpaid invoices, decide per partial invoice (refund / forfeit), settle deposit, status cancelled. */
export function CancelLeaseModal({ open, onClose, lease, invoices, payments, expenses, actions }: CancelLeaseModalProps) {
  const toast = useToast()
  const balance = useMemo(() => depositBalance(lease, payments, expenses), [lease, payments, expenses])
  const [date, setDate] = useState(todayISO())
  const [decisions, setDecisions] = useState<Record<string, PartialDecision>>({})
  const [settlement, setSettlement] = useState<DepositSettlement>(emptySettlement(balance.held))
  const [saving, setSaving] = useState(false)
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoMissing, setPhotoMissing] = useState(false)

  const leaseInvoices = useMemo(() => invoices.filter((i) => i.lease_id === lease.id && i.status !== 'void'), [invoices, lease.id])
  const unpaid = leaseInvoices.filter((i) => paidAmountFor(i.id, payments) === 0)
  const partial = leaseInvoices.filter((i) => {
    const p = paidAmountFor(i.id, payments)
    return p > 0 && p < i.total_amount
  })
  const unrecorded = useMemo(() => unrecordedRentRefunds(lease.id, invoices, payments, expenses), [lease.id, invoices, payments, expenses])

  useEffect(() => {
    if (!open) return
    setDate(todayISO())
    setDecisions({})
    setPhoto(null)
    setPhotoMissing(false)
    setSettlement(emptySettlement(balance.held))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const missing = partial.some((i) => !decisions[i.id])
  const settlementError = balance.held > 0 ? validateSettlement(settlement, balance.held, 0) : null
  const dateError = !date ? 'Tanggal pembatalan wajib diisi.' : null
  const notStarted = Boolean(date) && date < lease.start_date
  // the typed date is a check-out day: end_date = the night before, never before start_date (cancelledLeaseEndDate)
  const cancelEnd = date ? cancelledLeaseEndDate(lease, date) : null
  // the rule every screen uses after saving (isCancelledWithoutStay): end_date clamped to start_date = no night stayed
  const noStay = cancelEnd !== null && isCancelledWithoutStay({ status: 'cancelled', start_date: lease.start_date, end_date: cancelEnd })

  const takesDeposit = balance.held > 0 && settlement.damage > 0
  const submit = async () => {
    if (missing || settlementError || dateError) return
    if (takesDeposit && actions.proofRequired && !photo) {
      setPhotoMissing(true)
      return
    }
    setSaving(true)
    try {
      const save = (proof?: Proof) =>
        actions.cancelLease({ lease, invoices, payments, partialDecisions: decisions, settlement: balance.held > 0 ? settlement : emptySettlement(0), dateISO: date, ...(proof ? { proof } : {}) })
      await (takesDeposit && photo ? actions.withProof('Batalkan sewa', photo, save) : save())
      toast.success('Sewa dibatalkan.')
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membatalkan sewa.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Batalkan sewa"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Kembali
          </Button>
          <Button variant="danger" onClick={submit} loading={saving} disabled={missing || Boolean(settlementError || dateError)}>
            Batalkan sewa
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          Sewa dibatalkan seolah tidak pernah berjalan: kamar dianggap tidak pernah dihuni. Gunakan <strong>Checkout</strong> bila penyewa memang pernah tinggal.
        </p>
        <Input
          label="Tanggal pembatalan"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          required
          error={dateError ?? undefined}
          hint={notStarted ? `Sewa belum mulai (${formatDate(lease.start_date)}); tanggal ini dipakai untuk pencatatan pengembalian.` : undefined}
        />
        <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
          <Row label="Tagihan belum bayar → dibatalkan" value={unpaid.length} />
          <Row label="Tagihan DP / sebagian → perlu keputusan" value={partial.length} />
          {/* end_date shown back as its check-out day (= the typed date) like the list and the detail page; a cancel up to
              the day after the start stores end_date = start_date, which every screen shows as no night stayed (the
              list says 'Berakhir <start>'), so no check-out day is claimed here either */}
          {cancelEnd && <Row label="Sewa berakhir menjadi" value={noStay ? 'Belum ada malam menginap' : formatCheckout(cancelEnd)} />}
        </div>
        <PartialDecisionList invoices={partial} payments={payments} decisions={decisions} onChange={setDecisions} />
        <UnrecordedRefundsNote refunds={unrecorded} />
        <DepositSettlementForm balance={balance} value={settlement} onChange={setSettlement} rentCapacity={0} error={settlementError} />
        {takesDeposit && <ProofPhotoField value={photo} onChange={setPhoto} required={actions.proofRequired} error={photoMissing ? PROOF_REQUIRED_MESSAGE : undefined} />}
      </div>
    </Modal>
  )
}

// ---------- move room ----------

export interface MoveRoomModalProps {
  open: boolean
  onClose: () => void
  lease: Lease
  rooms: Room[]
  leases: Lease[]
  currentRoom: Room | undefined
  actions: LeaseActions
  /**
   * SPEC 7.22: the tenant moves AND changes the kind of stay (harian in B3 -> mingguan in A10). A lease keeps its
   * period type, so this is a check-out of this lease on the move day followed by a new lease in the target room; the
   * lease page runs both with its existing dialogs.
   */
  onChangeType?: (move: MoveWithNewType) => void
  /** the lease's invoices and all payments: what is paid but unused at the move (SPEC 7.24) */
  invoices?: Invoice[]
  payments?: Payment[]
  /** for the sentence a "Hanya input" member reads before saving (SPEC 7.38) */
  tenantName?: string
}

/**
 * SPEC 7.22 / 7.24: a move into another kind of stay. `unused`: paid nights left in the old stay. 'useFirst': the tenant
 * moves now on the old lease and uses them up; the new stay starts on `newStart` (the day after the last paid night).
 * 'credit': the new stay starts on the move day and `credit` rupiah come off its first invoice. 'none': nothing is left.
 */
export interface MoveWithNewType {
  room: Room
  periodType: PeriodType
  /** the day the tenant changes rooms */
  date: string
  mode: 'none' | 'useFirst' | 'credit'
  /** the day the old lease is checked out and the new stay starts */
  newStart: string
  /** rupiah off the new stay's first invoice ('credit' only, else 0) */
  credit: number
  /** paid nights left on the move day */
  unusedNights: number
}

/**
 * SPEC 2b.9: same kos, same kind of stay -> change room (and price) on this lease, note appended. SPEC 7.22: another
 * kind of stay in the new room -> check-out + new lease (onChangeType).
 */
export function MoveRoomModal({ open, onClose, lease, rooms, leases, currentRoom, actions, onChangeType, invoices, payments, tenantName }: MoveRoomModalProps) {
  const { simple, showSaved } = useSimpleUi()
  const toast = useToast()
  const [roomId, setRoomId] = useState('')
  /** the kind of stay in the new room; the lease's own = an ordinary move */
  const [newType, setNewType] = useState<PeriodType>(lease.period_type)
  const changesType = newType !== lease.period_type
  const [date, setDate] = useState(todayISO())
  const [price, setPrice] = useState(lease.price_per_period)
  const [saving, setSaving] = useState(false)
  const [touched, setTouched] = useState(false)
  // SPEC 7.38: a "Hanya input" member moves the guest and nothing else, also with the correction flag: the new room's
  // rate must not replace an agreed price without her choosing it
  const mayPrice = actions.canEditLeaseTerms && !simple
  /** the move in one sentence, for "Ubah" or "Simpan" */
  const [confirming, setConfirming] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const lock = useSaveLock()

  useEffect(() => {
    if (!open) return
    setRoomId('')
    setNewType(lease.period_type)
    setDate(todayISO())
    setPrice(lease.price_per_period)
    priceCheck.reset()
    setTouched(false)
    setConfirming(false)
    setFailure(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const today = todayISO()
  const candidates = useMemo(
    () =>
      rooms
        .filter((r) => r.property_id === lease.property_id && r.id !== lease.room_id)
        .map((r) => {
          // a new lease (another kind of stay) has its own length, checked by the Sewa baru form: here the room only has
          // to be free on the move day. An ordinary move needs it free to the lease's last billed night. Either way a
          // booking that starts later does not block (SPEC 7.20, 7.32).
          const availability = changesType ? roomAvailability(r, leases, date, date, lease.id, today) : moveRoomAvailability(r, leases, lease, date, today)
          /** the booked guest this lease would have to leave the room for, or the one that refuses the move (SPEC 7.32) */
          return { room: r, availability, booking: moveNextBooking(leases, r.id, date, today, availability) }
        })
        .sort((a, b) => a.room.name.localeCompare(b.room.name, undefined, { numeric: true })),
    [rooms, leases, lease, date, today, changesType],
  )
  const target = candidates.find((c) => c.room.id === roomId)
  // SPEC 7.24: nights already paid in the old stay that the move leaves unused
  const unused = useMemo(() => unusedPaidRent(lease.id, invoices ?? [], payments ?? [], date), [lease.id, invoices, payments, date])
  const hasUnused = changesType && unused.nights > 0 && unused.amount > 0 && unused.resumeOn !== null
  const unit = PERIOD_UNIT_LABEL[lease.period_type]
  // SPEC 7.14: only a NEW price is questioned (the price the lease already has is not this dialog's business)
  const newPrice = Boolean(target) && !changesType && mayPrice && price !== lease.price_per_period
  const priceCheck = usePriceConfirm(price, roomPriceFor(target?.room, lease.period_type), unit, newPrice)
  // a cleared price field is 0: never written as the lease's new price (a lease already at 0 still moves)
  const priceZero = newPrice && price <= 0

  const pickRoom = (id: string) => {
    setRoomId(id)
    // Staff keep the agreed price (SPEC 6.2), and so does every "Hanya input" member (SPEC 7.38).
    if (!mayPrice) return
    const r = rooms.find((x) => x.id === id)
    const p = roomPriceFor(r, lease.period_type)
    if (p != null) setPrice(p)
  }

  const submit = async (confirmed = false) => {
    if (!target || target.availability !== 'kosong') return setConfirming(false)
    if (changesType) {
      // with paid nights left the two buttons in the dialog decide (changeType); without, straight on
      if (!hasUnused) onChangeType?.({ room: target.room, periodType: newType, date, mode: 'none', newStart: date, credit: 0, unusedNights: 0 })
      return
    }
    setTouched(true)
    if (priceZero) return
    if (!priceCheck.ok) {
      priceCheck.focus()
      return
    }
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    try {
      await actions.moveRoom(lease, currentRoom, target.room, mayPrice && price !== lease.price_per_period ? price : null, date)
      if (simple) showSaved(`Pindah ke kamar ${target.room.name}${tenantName ? `, atas nama ${tenantName},` : ''} sudah tersimpan. Harga sewa tetap ${formatRupiah(lease.price_per_period)} / ${unit}.`)
      else toast.success(`Pindah ke kamar ${target.room.name} dicatat.`)
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal memindahkan kamar.'
      toast.error(message)
      setFailure(saveFailureText(message))
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  const changeType = (mode: 'useFirst' | 'credit') => {
    if (!date || !target || target.availability !== 'kosong' || !hasUnused || !unused.resumeOn) return
    onChangeType?.({
      room: target.room,
      periodType: newType,
      date,
      mode,
      newStart: mode === 'useFirst' ? unused.resumeOn : date,
      credit: mode === 'credit' ? unused.amount : 0,
      unusedNights: unused.nights,
    })
  }
  const canChange = Boolean(date) && Boolean(target) && target?.availability === 'kosong'
  // "Pakai dulu" moves THIS lease into the room first, under the ordinary move rule (a booking that starts before the
  // lease's last billed night refuses it)
  // (the lease is checked out right after, at the end of its paid nights, so its Rencana keluar does not count)
  const useFirstAvailability = target ? moveRoomAvailability(target.room, leases, lease, date, today, { ignorePlan: true }) : null
  const canUseFirst = canChange && useFirstAvailability === 'kosong'
  const useFirstBlocker = target && useFirstAvailability === 'dipesan' ? moveNextBooking(leases, target.room.id, date, today, 'dipesan') : null
  // an ordinary move refused only because the tenant's Rencana keluar runs past a booking: say so (SPEC 7.32)
  const planned = plannedCheckoutOf(lease)
  const planBlocks = !changesType && planned !== null && candidates.some((c) => c.availability === 'dipesan' && moveBlockedByPlan(c.room, leases, lease, date, today))

  return (
    <Modal
      open={open}
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : onClose}
      title={confirming ? 'Sudah benar?' : 'Pindah kamar'}
      alert={simple && !confirming ? (failure ?? undefined) : undefined}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />
        ) : (
        <>
          <CancelButton onClick={onClose}>
            Batal
          </CancelButton>
          {!hasUnused && (
            <Button onClick={() => void submit()} loading={saving} disabled={!date || !target || target.availability !== 'kosong'}>
              {changesType ? 'Lanjut: check-out' : simple ? 'Pindahkan penyewa' : 'Pindahkan'}
            </Button>
          )}
        </>
        )
      }
    >
      {confirming && target ? (
        <ConfirmBody sentence={moveRoomSentence({ from: currentRoom?.name ?? '?', to: target.room.name, tenant: tenantName, date, price: lease.price_per_period, unit })} />
      ) : (
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          Pindah dalam kos yang sama mengubah kamar pada sewa ini; tagihan yang sudah ada tidak berubah. Pindah ke kos lain: lakukan <strong>Checkout</strong> lalu{' '}
          {simple ? (
            <>
              <strong>Check-in</strong> dari layar Catat.
            </>
          ) : (
            <>
              buat{' '}
              <Link to={`/sewa/baru?tenant=${lease.tenant_id}`} className="font-medium text-brand-700 hover:underline">
                sewa baru
              </Link>{' '}
              di kos tujuan.
            </>
          )}
        </p>
        <Input label="Tanggal pindah" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        {onChangeType && (
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-slate-700">Jenis sewa di kamar baru</span>
            <div role="radiogroup" aria-label="Jenis sewa di kamar baru" className="grid grid-cols-3 rounded-lg border border-slate-200 bg-white p-1 text-sm">
              {PERIOD_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={t === newType}
                  onClick={() => setNewType(t)}
                  className={clsx('min-h-11 rounded-md px-1 py-2 font-medium transition-colors sm:min-h-0 sm:py-1.5', t === newType ? 'bg-brand-700 text-white' : 'text-slate-600 hover:bg-slate-100')}
                >
                  {PERIOD_TYPE_LABEL[t]}
                  {t === lease.period_type && ' (tetap)'}
                </button>
              ))}
            </div>
          </div>
        )}
        {changesType && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="move-change-type-note">
            Ganti dari {PERIOD_TYPE_LABEL[lease.period_type].toLowerCase()} ke {PERIOD_TYPE_LABEL[newType].toLowerCase()}: sewa ini di-<strong>check-out</strong> pada tanggal pindah, lalu{' '}
            <strong>sewa {PERIOD_TYPE_LABEL[newType].toLowerCase()} baru</strong> dibuat di kamar tujuan untuk penyewa yang sama. Dua langkah, dipandu berurutan.
          </p>
        )}
        <Select
          label="Kamar tujuan"
          value={roomId}
          onChange={(e) => pickRoom(e.target.value)}
          placeholder="Pilih kamar"
          required
          options={candidates.map((c) => ({
            value: c.room.id,
            label: moveRoomOptionLabel(c.room, c.availability, c.booking),
            disabled: c.availability !== 'kosong',
          }))}
          hint={candidates.length === 0 ? 'Tidak ada kamar lain di kos ini.' : MOVE_ROOM_HINT}
        />
        {planBlocks && planned && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="move-plan-note">
            {movePlanNote(planned)}
          </p>
        )}
        {target && target.availability === 'kosong' && target.booking && !changesType && (
          <p className="rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-900" data-testid="move-booking-note">
            {moveBookingNote(target.room.name, target.booking)}
          </p>
        )}
        {target && !changesType && !mayPrice && (
          <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
            Harga sewa tetap {formatRupiah(lease.price_per_period)} / {PERIOD_UNIT_LABEL[lease.period_type]}. {simple ? 'Kalau harganya berubah, beri tahu pemilik.' : 'Hanya pemilik/admin yang dapat mengubah harga sewa.'}
          </p>
        )}
        {target && !changesType && mayPrice && (
          <PriceField
            label={`Harga baru per ${PERIOD_UNIT_LABEL[lease.period_type]} (${PERIOD_TYPE_LABEL[lease.period_type]})`}
            value={price}
            onChange={setPrice}
            standard={roomPriceFor(target.room, lease.period_type)}
            unit={PERIOD_UNIT_LABEL[lease.period_type]}
            error={touched && priceZero ? `Harga per ${PERIOD_UNIT_LABEL[lease.period_type]} harus lebih dari 0.` : undefined}
            extraHint={`Harga sekarang ${formatRupiah(lease.price_per_period)}; berlaku untuk tagihan berikutnya.`}
          />
        )}
        <PriceConfirm state={priceCheck} showError={touched} />
        {hasUnused && unused.paidThrough && unused.resumeOn && (
          <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900" data-testid="move-unused">
            <p>
              <strong>
                Sisa {unused.nights} malam sudah dibayar ({formatRupiah(unused.amount)})
              </strong>
              , sampai malam {formatDate(unused.paidThrough, 'd MMM')}. Pilih:
            </p>
            <Button type="button" fullWidth disabled={!canUseFirst} onClick={() => changeType('useFirst')}>
              Pakai dulu: {PERIOD_TYPE_LABEL[newType].toLowerCase()} mulai {formatDate(unused.resumeOn, 'd MMM')}
            </Button>
            <p className="text-xs">
              Penyewa pindah sekarang dan menghabiskan malam yang sudah dibayar di kamar baru; sewa {PERIOD_TYPE_LABEL[newType].toLowerCase()} mulai{' '}
              {formatDate(unused.resumeOn)} dengan harga penuh.
            </p>
            <Button type="button" variant="outline" fullWidth disabled={!canChange} onClick={() => changeType('credit')}>
              Potong {formatRupiah(unused.amount)} dari harga {PERIOD_TYPE_LABEL[newType].toLowerCase()}
            </Button>
            <p className="text-xs">
              Sewa {PERIOD_TYPE_LABEL[newType].toLowerCase()} mulai {formatDate(date)}; tagihan pertamanya dipotong {formatRupiah(unused.amount)}.
            </p>
            {!canChange && <p className="text-xs font-medium">Pilih kamar tujuan dulu.</p>}
            {canChange && !canUseFirst && (
              <p className="text-xs font-medium" data-testid="move-use-first-refused">
                {useFirstBlocker
                  ? `Kamar ini dipesan mulai ${formatDate(useFirstBlocker.start_date, 'd MMM')}, sebelum sewa lama selesai`
                  : 'Kamar ini tidak kosong sampai sewa lama selesai'}
                , jadi "Pakai dulu" tidak bisa: pakai "Potong dari harga", atau pilih kamar lain.
              </p>
            )}
          </div>
        )}
      </div>
      )}
    </Modal>
  )
}

// ---------- add-on ----------

export interface AddonModalProps {
  open: boolean
  onClose: () => void
  lease: Lease
  catalog: AddonCatalogItem[]
  actions: LeaseActions
}

export function AddonModal({ open, onClose, lease, catalog, actions }: AddonModalProps) {
  const toast = useToast()
  const [catalogId, setCatalogId] = useState('custom')
  const [name, setName] = useState('')
  const [amount, setAmount] = useState(0)
  const [billing, setBilling] = useState<AddonBilling>('per_period')
  const [saving, setSaving] = useState(false)

  const items = useMemo(() => catalog.filter((c) => c.property_id === null || c.property_id === lease.property_id), [catalog, lease.property_id])

  useEffect(() => {
    if (!open) return
    setCatalogId('custom')
    setName('')
    setAmount(0)
    setBilling('per_period')
  }, [open])

  const pick = (id: string) => {
    setCatalogId(id)
    const item = items.find((c) => c.id === id)
    if (item) {
      setName(item.name)
      setAmount(item.default_price)
      setBilling(item.billing)
    }
  }

  const submit = async () => {
    setSaving(true)
    try {
      await actions.addAddon(lease, name, amount, billing)
      toast.success('Add-on ditambahkan. Berlaku untuk tagihan berikutnya.')
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menambah add-on.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Tambah add-on"
      size="sm"
      footer={
        <>
          <CancelButton onClick={onClose}>
            Batal
          </CancelButton>
          <Button onClick={submit} loading={saving} disabled={!name.trim()}>
            Tambah
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Select
          label="Dari katalog"
          value={catalogId}
          onChange={(e) => pick(e.target.value)}
          options={[{ value: 'custom', label: 'Add-on lain (isi manual)' }, ...items.map((c) => ({ value: c.id, label: `${c.name} · ${formatRupiah(c.default_price)} · ${ADDON_BILLING_LABEL[c.billing]}` }))]}
        />
        <Input label="Nama" value={name} onChange={(e) => setName(e.target.value)} required error={!name.trim() ? 'Nama wajib diisi.' : undefined} />
        <MoneyInput label="Jumlah" value={amount} onChange={setAmount} />
        <Select label="Penagihan" value={billing} onChange={(e) => setBilling(e.target.value as AddonBilling)} options={ADDON_BILLINGS.map((b) => ({ value: b, label: ADDON_BILLING_LABEL[b] }))} />
        <p className="text-xs text-slate-500">Add-on hanya memengaruhi tagihan yang dibuat setelah ini; tagihan yang sudah ada tidak berubah.</p>
      </div>
    </Modal>
  )
}

/** Shown in the add-on list on the detail page. */
export function describeAddon(a: LeaseAddon): string {
  return `${formatRupiah(a.amount)} · ${ADDON_BILLING_LABEL[a.billing]}`
}

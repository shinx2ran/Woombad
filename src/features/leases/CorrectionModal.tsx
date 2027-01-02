import { useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { SheetStep, SlowNote, CancelButton, Button, CONFIRM_ARM_MS, ConfirmBody, ConfirmFooter, DateShortcuts, Input, Modal, MoneyInput, useSimpleUi, useToast } from '../../components/ui'
import { correctionSentence, forSimple } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import type { Expense, Invoice, Lease, LeaseAddon, Payment, Room, Tenant } from '../../types/db'
import { PAYMENT_METHOD_LABEL } from '../../types/db'
import { formatDate, formatRupiah, formatStay, todayISO } from '../../lib/format'
import { cancelledText, checkinTooOldToCancel, correctionBase, checkoutEditable, editableDeposit, editablePayment, correctionNoteLine, initialCorrection, planCorrection, skippedWarnings, PAYMENTS_LOCKED_MESSAGE, REENTRY_MONEY_MESSAGE, type CorrectionForm } from './correctionModel'
import { roomPriceFor } from './leaseUtils'
import { StayConfirm } from './StayConfirm'
import { useStayConfirm } from './useStayConfirm'
import { CancelUnsureError, CorrectionPartialError, type LeaseActions } from './useLeaseActions'
import { CANCEL_CHECKIN_TOO_OLD_MESSAGE } from '../../lib/repo/types'
import { saveFailureText } from '../../lib/networkError'
import { readDraft, removeDraft, saveDraft } from '../../lib/formDraft'
import { correctionNoteKey, lineCount, SAVING_MAX_AGE_MS, type CorrectionNote } from '../quick/checkinRecovery'

export interface CorrectionModalProps {
  onClose: () => void
  lease: Lease
  /** the lease's invoices */
  invoices: Invoice[]
  payments: Payment[]
  /** the lease's: what of the deposit was given back */
  expenses?: Expense[]
  /** the lease's: what is paid per night, week or month */
  addons?: LeaseAddon[]
  /** every lease of the org: the room double-booking check */
  leases: Lease[]
  tenants: Pick<Tenant, 'id' | 'full_name'>[]
  room: Room | undefined
  actions: LeaseActions
}

const FIELD = 'h-12 text-base'

/** An agreed price that stays, the rent still owed or paid too much, and a deposit that is not received as agreed: 'Kurang bayar …. Deposit: ….' */
const moneyLines = (plan: { moneyText: string | null; priceNote?: string | null; depositText?: string | null }): string =>
  [plan.priceNote && `${plan.priceNote}.`, plan.moneyText && `${plan.moneyText}.`, plan.depositText].filter(Boolean).join(' ')

/** The red "Ya" waits a moment: a double tap on "Batalkan check-in ini" must not confirm. */
function CancelCheckinFooter({ onNo, onYes, saving }: { onNo: () => void; onYes: () => void; saving: boolean }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), CONFIRM_ARM_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <>
      <SlowNote saving={saving} />
      {/* not `disabled` while it waits: a grey button reads as "something is still missing" */}
      <Button variant="danger" aria-disabled={armed ? undefined : true} onClick={() => armed && onYes()} loading={saving}>
        Ya, batalkan check-in
      </Button>
      <Button variant="outline" onClick={onNo} disabled={saving}>
        Jangan batalkan
      </Button>
    </>
  )
}

/**
 * SPEC 7.37 'Koreksi harga / tanggal': one screen with the saved check-in, check-out, total, deposit and money received,
 * what changes (Sebelum → Sesudah), what it means for the money and one Save. Mount it only while open: it keeps the
 * records it was opened on, and saving refuses when they changed elsewhere meanwhile.
 */
export function CorrectionModal({ onClose, lease, invoices, payments, expenses, addons, leases, tenants, room, actions }: CorrectionModalProps) {
  const toast = useToast()
  const [base] = useState(() => ({ ...correctionBase(lease, invoices, payments, expenses, addons), paymentsLocked: !actions.isAdmin && lease.status !== 'active' }))
  const [form, setForm] = useState<CorrectionForm>(() => initialCorrection(base))
  const [saving, setSaving] = useState(false)
  const [tried, setTried] = useState(false)
  /** the last save's failure; `partial` = some of it was saved, so saving again is off; `asIs` = the text says itself what is saved */
  const [failure, setFailure] = useState<{ message: string; partial: boolean; asIs?: boolean } | null>(null)
  const { simple, showSaved } = useSimpleUi()
  /** SPEC 7.38: one screen at a time: the form, the sentence before saving, or the question before cancelling */
  const [screen, setScreen] = useState<'form' | 'confirm' | 'cancel'>('form')
  const lock = useSaveLock()
  const today = todayISO()
  const set = (patch: Partial<CorrectionForm>) => setForm((f) => ({ ...f, ...patch }))

  const { invoice } = base
  const active = base.lease.status === 'active'
  const payment = editablePayment(base)
  const depositPayment = editableDeposit(base)
  const standardRate = roomPriceFor(room, base.lease.period_type)
  const plan = planCorrection(base, form, { leases, tenants, standardRate, today })
  const confirm = useStayConfirm([...(plan.priceMessage ? [plan.priceMessage] : []), ...plan.warnings.map((w) => w.message)])
  const changed = plan.changes.length > 0
  const canSave = changed && !plan.error && !saving && !failure?.partial

  const tenantName = tenants.find((t) => t.id === base.lease.tenant_id)?.full_name
  const roomName = room?.name ?? '?'

  const submit = async (confirmed = false) => {
    if (!canSave) return setScreen('form')
    if (!confirm.ok) {
      setScreen('form')
      setTried(true)
      confirm.focus()
      return
    }
    if (simple && !confirmed) return setScreen('confirm')
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    const skipped = confirm.confirmed ? skippedWarnings(plan) : []
    // SPEC 7.38: each step is saved by itself and the phone may close the app in between: the first screen reads this note
    const noteKey = correctionNoteKey(base.lease.org_id, base.lease.id)
    const earlier = simple ? readDraft<CorrectionNote>(noteKey, SAVING_MAX_AGE_MS) : null
    if (simple) {
      const line = correctionNoteLine(plan.changes, skipped, form.reason, today)
      const note: CorrectionNote = { line, before: lineCount(base.lease.notes, line), wanted: plan.changes.map(({ label, to }) => ({ label, to })) }
      saveDraft(noteKey, note)
    }
    try {
      const result = await actions.correctLease({ base, form, standardRate, skipped, tenants })
      if (simple) removeDraft(noteKey)
      const money = moneyLines(result.plan)
      const saved = `Koreksi tersimpan.${money ? ` ${money}` : ''}`
      if (simple) showSaved(`Koreksi kamar ${roomName}${tenantName ? `, atas nama ${tenantName},` : ''} sudah tersimpan.${money ? ` ${money}` : ''}`)
      else toast.success(saved)
      if (result.noteWarning) toast.error(result.noteWarning)
      onClose()
    } catch (err) {
      // refused with nothing saved: nothing to finish, unless an earlier try left something
      if (simple && !(err instanceof CorrectionPartialError)) {
        if (earlier) saveDraft(noteKey, earlier)
        else removeDraft(noteKey)
      }
      const message = err instanceof Error ? err.message : 'Gagal menyimpan koreksi.'
      setFailure({ message: simple ? forSimple(message, 'lewat tombol “Ubah check-in”') : message, partial: err instanceof CorrectionPartialError })
      toast.error(message)
      setScreen('form')
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  const cancelCheckin = async () => {
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    try {
      const result = await actions.cancelMistakenCheckin(base.lease)
      const text = cancelledText(result.amount_kept, result)
      if (simple) showSaved(text)
      else toast.success(text, { durationMs: 10_000 })
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Check-in belum dibatalkan. Coba lagi.'
      setFailure({ message, partial: false, asIs: err instanceof CancelUnsureError })
      toast.error(message)
      setScreen('form')
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  if (screen !== 'form') {
    const amounts: Partial<Record<string, number>> = { total: form.total, deposit: form.deposit, received: form.received ?? undefined, depositReceived: form.depositReceived ?? undefined }
    return (
      <Modal
        open
        onClose={() => (saving ? undefined : setScreen('form'))}
        title={screen === 'confirm' ? 'Sudah benar?' : 'Batalkan check-in'}
        footer={
          screen === 'confirm' ? (
            <ConfirmFooter onEdit={() => setScreen('form')} onSave={() => void submit(true)} saving={saving} />
          ) : (
            <CancelCheckinFooter onNo={() => setScreen('form')} onYes={() => void cancelCheckin()} saving={saving} />
          )
        }
      >
        {screen === 'confirm' ? (
          <ConfirmBody
            sentence={correctionSentence({
              room: roomName,
              tenant: tenantName,
              changes: plan.changes.map((c) => ({ ...c, amount: amounts[c.key] })),
              money: moneyLines(plan).replace(/\.$/, '') || null,
            })}
          />
        ) : (
          <div className="space-y-3" data-testid="batal-checkin">
            {/* "Kembali" from this question is "Jangan batalkan" */}
            <SheetStep />
            <p className="text-base text-slate-700">
              Dipakai bila check-in ini salah input: sewanya dibatalkan, kamar kosong lagi, dan tagihan yang belum dibayar dibatalkan. Uang yang sudah tercatat tidak dihapus.
            </p>
            {payments.some((p) => p.lease_id === base.lease.id) && (
              <p className="rounded-lg border-2 border-amber-400 bg-amber-50 p-3 text-lg font-semibold text-amber-950" data-testid="batal-checkin-uang">
                {REENTRY_MONEY_MESSAGE}
              </p>
            )}
            <p className="text-lg font-semibold text-slate-900">
              Batalkan check-in kamar {roomName} atas nama {tenantName ?? 'penyewa ini'}?
            </p>
          </div>
        )}
      </Modal>
    )
  }

  // SPEC 7.38: her sheet names the room and the person (a wrong card tapped is seen here), and what keeps "Simpan"
  // off stands beside it instead of somewhere above
  const title = simple ? ['Ubah check-in', room && `Kamar ${room.name}`, tenantName].filter(Boolean).join(' · ') : 'Koreksi harga / tanggal'
  const alert = simple ? (failure ? (failure.partial || failure.asIs ? failure.message : saveFailureText(failure.message)) : plan.error) : null

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      alert={alert ? <span data-testid={failure ? 'koreksi-failure' : 'koreksi-error'}>{alert}</span> : undefined}
      footer={
        <>
          {failure?.partial ? (
            <Button variant="ghost" className="h-12 text-base" onClick={onClose}>
              Tutup
            </Button>
          ) : (
            <CancelButton className="h-12 text-base" onClick={onClose}>
              Batal
            </CancelButton>
          )}
          <Button className="h-12 text-base" onClick={() => void submit()} loading={saving} disabled={!canSave}>
            Simpan koreksi
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-base text-slate-700">Ubah hanya yang salah, lalu tekan Simpan koreksi.</p>

        {/* each date with its shortcuts right under it, before the words: between two fields nobody could tell
            whose they are. No "Besok" for a check-in being corrected: that guest is already here. */}
        <div className="space-y-1">
          <Input
            label="Tanggal masuk"
            type="date"
            className={FIELD}
            value={active ? form.startDate : base.lease.start_date}
            onChange={(e) => set({ startDate: e.target.value })}
            disabled={!active}
          />
          {active && <DateShortcuts value={form.startDate} onPick={(startDate) => set({ startDate })} />}
          <p className="text-xs text-slate-500">
            {active ? 'Kalau tanggal masuk diubah, tanggal keluar ikut bergeser. Periksa lagi tanggal keluar.' : 'Sewa sudah selesai: tanggal masuk tidak bisa diubah lagi. Kalau salah, beri tahu pemilik.'}
          </p>
        </div>
        <div className="space-y-1">
          <Input
            label="Tanggal keluar"
            type="date"
            className={FIELD}
            value={plan.checkoutDate}
            // a guest who already left cannot leave on a day that has yet to come
            max={active ? undefined : today}
            onChange={(e) => set({ checkoutDate: e.target.value })}
            disabled={!checkoutEditable(base.lease)}
          />
          {checkoutEditable(base.lease) && <DateShortcuts value={plan.checkoutDate} onPick={(checkoutDate) => set({ checkoutDate })} tomorrow={active} />}
          <p className="text-xs text-slate-500">
            {checkoutEditable(base.lease) ? 'Hari penyewa keluar (check-out).' : 'Tanggal keluar sewa ini tidak tercatat, jadi tidak bisa diubah di sini.'}
          </p>
        </div>

        {invoice ? (
          <div className="space-y-1">
            <MoneyInput
              label="Total sewa"
              className={FIELD}
              value={form.total}
              onChange={(total) => set({ total })}
              hint={`Tagihan ${invoice.invoice_number} · ${formatStay(invoice.period_start, invoice.period_end)}`}
            />
            {base.rentCount > 1 && (
              <p className="text-sm text-slate-600" data-testid="koreksi-earlier">
                Sewa ini punya {base.rentCount} tagihan. Hanya tagihan terakhir yang berubah; harga tagihan sebelumnya tidak ikut berubah.
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-slate-600">Sewa ini belum punya tagihan, jadi total sewa belum bisa diubah.</p>
        )}

        <MoneyInput label="Deposit disepakati" className={FIELD} value={form.deposit} onChange={(deposit) => set({ deposit })} />
        {depositPayment && (
          <MoneyInput
            label="Deposit diterima"
            className={FIELD}
            value={form.depositReceived ?? 0}
            onChange={(depositReceived) => set({ depositReceived })}
            hint={`Uang jaminan yang benar-benar diterima ${formatDate(depositPayment.paid_at)} · ${PAYMENT_METHOD_LABEL[depositPayment.method]}${depositPayment.proof_path ? '. Kalau jumlahnya diubah, foto bukti dicek ulang.' : ''}`}
          />
        )}

        {base.paymentsLocked && base.depositReceived > 0 && (
          <p className="text-sm text-slate-600" data-testid="koreksi-deposit-terkunci">
            Deposit diterima: {formatRupiah(base.depositReceived)}. {PAYMENTS_LOCKED_MESSAGE}
          </p>
        )}

        {payment ? (
          <MoneyInput
            label="Uang sewa diterima"
            className={FIELD}
            value={form.received}
            onChange={(received) => set({ received })}
            hint={`Dibayar ${formatDate(payment.paid_at)} · ${PAYMENT_METHOD_LABEL[payment.method]}${payment.proof_path ? '. Kalau jumlahnya diubah, foto bukti dicek ulang.' : ''}`}
          />
        ) : (
          invoice && (
            <div className="space-y-1" data-testid="koreksi-payments">
              <p className="text-sm font-medium text-slate-700">Uang sewa diterima</p>
              {base.payments.length === 0 ? (
                <p className="text-sm text-slate-600">Belum ada uang yang tercatat. Catat lewat tombol “{simple ? 'Terima pembayaran' : 'Catat pembayaran'}”.</p>
              ) : (
                <>
                  <ul className="rounded-lg bg-slate-50 px-3 py-2 text-base">
                    {base.payments.map((p) => (
                      <li key={p.id} className="flex justify-between gap-3">
                        <span className="text-slate-600">
                          {formatDate(p.paid_at)} · {PAYMENT_METHOD_LABEL[p.method]}
                        </span>
                        <span className="tabular-nums">{formatRupiah(p.amount)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-sm text-slate-600">
                    {base.paymentsLocked
                      ? PAYMENTS_LOCKED_MESSAGE
                      : base.payments.length > 1
                      ? `Ada beberapa pembayaran: perbaiki satu per satu ${simple ? 'lewat tombol “Ubah pembayaran”' : 'di bagian “Pembayaran”'}.`
                      : 'Uang ini dipotong dari jaminan, jadi jumlahnya tidak bisa diubah di sini.'}
                  </p>
                </>
              )}
            </div>
          )
        )}

        <Input label="Alasan (opsional)" className={FIELD} value={form.reason} onChange={(e) => set({ reason: e.target.value })} placeholder="mis. salah ketik" />

        {changed && (
          <section className="space-y-2 rounded-lg bg-slate-50 p-3" aria-label="Sebelum → Sesudah" data-testid="koreksi-changes">
            <h3 className="text-sm font-semibold text-slate-700">Sebelum → Sesudah</h3>
            <ul className="space-y-1.5">
              {plan.changes.map((c) => (
                <li key={c.key} className="text-base">
                  <span className="block text-sm text-slate-600">{c.label}</span>
                  <span className="flex flex-wrap items-center gap-x-1.5 tabular-nums">
                    <span className="text-slate-500 line-through decoration-slate-300">{c.from}</span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" aria-label="menjadi" />
                    <span className="font-semibold text-slate-900">{c.to}</span>
                  </span>
                </li>
              ))}
            </ul>
            {plan.priceNote && (
              <p className="text-base text-slate-900" data-testid="koreksi-harga-tetap">
                {plan.priceNote}.
              </p>
            )}
            {plan.moneyText && (
              <p className="border-t border-slate-200 pt-2 text-base font-semibold text-slate-900" data-testid="koreksi-money">
                {plan.moneyText}
              </p>
            )}
            {plan.depositText && (
              <p className="text-sm text-slate-700" data-testid="koreksi-deposit">
                {plan.depositText}
              </p>
            )}
          </section>
        )}

        <StayConfirm state={confirm} showError={tried} />

        {!simple && plan.error && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-base text-red-800" data-testid="koreksi-error">
            {plan.error}
          </p>
        )}
        {!simple && failure && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-base text-red-800" data-testid="koreksi-failure">
            {failure.message}
          </p>
        )}
        {/* SPEC 7.38: apart from Save and smaller. Owner/admin cancel with "Batalkan sewa" on the lease page. */}
        {active && !actions.isAdmin && !failure?.partial && (
          <div className="mt-8 border-t-2 border-slate-200 pt-6">
            {checkinTooOldToCancel(base.lease, today) ? (
              <p className="text-sm text-slate-700" data-testid="batal-checkin-lama">
                {CANCEL_CHECKIN_TOO_OLD_MESSAGE}
              </p>
            ) : (
              <Button variant="outline" className="border-red-700 text-red-700" onClick={() => setScreen('cancel')} disabled={saving}>
                Batalkan check-in ini
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

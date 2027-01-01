import { useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { Button, CONFIRM_ARM_MS, ConfirmBody, ConfirmFooter, DateShortcuts, Input, Modal, MoneyInput, useSimpleUi, useToast } from '../../components/ui'
import { correctionSentence } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import type { Invoice, Lease, Payment, Room, Tenant } from '../../types/db'
import { PAYMENT_METHOD_LABEL } from '../../types/db'
import { formatDate, formatRupiah, formatStay, todayISO } from '../../lib/format'
import { cancelledText, correctionBase, checkoutEditable, editablePayment, initialCorrection, planCorrection, skippedWarnings, type CorrectionForm } from './correctionModel'
import { roomPriceFor } from './leaseUtils'
import { StayConfirm } from './StayConfirm'
import { useStayConfirm } from './useStayConfirm'
import { CorrectionPartialError, type LeaseActions } from './useLeaseActions'

export interface CorrectionModalProps {
  onClose: () => void
  lease: Lease
  /** the lease's invoices */
  invoices: Invoice[]
  payments: Payment[]
  /** every lease of the org: the room double-booking check */
  leases: Lease[]
  tenants: Pick<Tenant, 'id' | 'full_name'>[]
  room: Room | undefined
  actions: LeaseActions
}

const FIELD = 'h-12 text-base'

/** The red "Ya" waits a moment: a double tap on "Batalkan check-in ini" must not confirm. */
function CancelCheckinFooter({ onNo, onYes, saving }: { onNo: () => void; onYes: () => void; saving: boolean }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), CONFIRM_ARM_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <>
      <Button variant="danger" onClick={onYes} loading={saving} disabled={!armed}>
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
export function CorrectionModal({ onClose, lease, invoices, payments, leases, tenants, room, actions }: CorrectionModalProps) {
  const toast = useToast()
  const [base] = useState(() => correctionBase(lease, invoices, payments))
  const [form, setForm] = useState<CorrectionForm>(() => initialCorrection(base))
  const [saving, setSaving] = useState(false)
  const [tried, setTried] = useState(false)
  /** the last save's failure; `partial` = some of it was saved, so saving again is off */
  const [failure, setFailure] = useState<{ message: string; partial: boolean } | null>(null)
  const { simple, showSaved } = useSimpleUi()
  /** SPEC 7.38: one screen at a time: the form, the sentence before saving, or the question before cancelling */
  const [screen, setScreen] = useState<'form' | 'confirm' | 'cancel'>('form')
  const lock = useSaveLock()
  const today = todayISO()
  const set = (patch: Partial<CorrectionForm>) => setForm((f) => ({ ...f, ...patch }))

  const { invoice } = base
  const active = base.lease.status === 'active'
  const payment = editablePayment(base)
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
    try {
      const result = await actions.correctLease({ base, form, standardRate, skipped: confirm.confirmed ? skippedWarnings(plan) : [], tenants })
      const saved = result.plan.moneyText ? `Koreksi tersimpan. ${result.plan.moneyText}.` : 'Koreksi tersimpan.'
      if (simple) showSaved(`Koreksi kamar ${roomName}${tenantName ? `, atas nama ${tenantName},` : ''} sudah tersimpan.${result.plan.moneyText ? ` ${result.plan.moneyText}.` : ''}`)
      else toast.success(saved)
      if (result.noteWarning) toast.error(result.noteWarning)
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal menyimpan koreksi.'
      setFailure({ message, partial: err instanceof CorrectionPartialError })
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
      const text = cancelledText(result.amount_kept)
      if (simple) showSaved(text)
      else toast.success(text, { durationMs: 10_000 })
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Check-in belum dibatalkan. Coba lagi.'
      setFailure({ message, partial: false })
      toast.error(message)
      setScreen('form')
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  if (screen !== 'form') {
    const amounts: Partial<Record<string, number>> = { total: form.total, deposit: form.deposit, received: form.received ?? undefined }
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
              money: plan.moneyText,
            })}
          />
        ) : (
          <div className="space-y-3" data-testid="batal-checkin">
            <p className="text-base text-slate-700">
              Dipakai bila check-in ini salah input: sewanya dibatalkan, kamar kosong lagi, dan tagihan yang belum dibayar dibatalkan. Uang yang sudah tercatat tidak dihapus.
            </p>
            <p className="text-lg font-semibold text-slate-900">
              Batalkan check-in kamar {roomName} atas nama {tenantName ?? 'penyewa ini'}?
            </p>
          </div>
        )}
      </Modal>
    )
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Koreksi harga / tanggal"
      footer={
        <>
          <Button variant="ghost" className="h-12 text-base" onClick={onClose}>
            {failure?.partial ? 'Tutup' : 'Batal'}
          </Button>
          <Button className="h-12 text-base" onClick={() => void submit()} loading={saving} disabled={!canSave}>
            Simpan koreksi
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-base text-slate-700">Ubah hanya yang salah, lalu tekan Simpan koreksi.</p>

        <Input
          label="Tanggal masuk"
          type="date"
          className={FIELD}
          value={active ? form.startDate : base.lease.start_date}
          onChange={(e) => set({ startDate: e.target.value })}
          disabled={!active}
          hint={active ? 'Kalau tanggal masuk diubah, tanggal keluar ikut bergeser. Periksa lagi tanggal keluar.' : 'Sewa sudah selesai: tanggal masuk hanya bisa diubah oleh pemilik.'}
        />
        {active && <DateShortcuts value={form.startDate} onPick={(startDate) => set({ startDate })} tomorrow />}
        <Input
          label="Tanggal keluar"
          type="date"
          className={FIELD}
          value={plan.checkoutDate}
          onChange={(e) => set({ checkoutDate: e.target.value })}
          disabled={!checkoutEditable(base.lease)}
          hint={checkoutEditable(base.lease) ? 'Hari penyewa keluar (check-out).' : 'Tanggal keluar sewa ini tidak tercatat, jadi tidak bisa diubah di sini.'}
        />
        {checkoutEditable(base.lease) && <DateShortcuts value={plan.checkoutDate} onPick={(checkoutDate) => set({ checkoutDate })} tomorrow />}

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
                <p className="text-sm text-slate-600">Belum ada uang yang tercatat. Catat lewat tombol “Catat pembayaran”.</p>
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
                    {base.payments.length > 1
                      ? 'Ada beberapa pembayaran: perbaiki satu per satu di bagian “Pembayaran”.'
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

        {plan.error && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-base text-red-800" data-testid="koreksi-error">
            {plan.error}
          </p>
        )}
        {failure && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-base text-red-800" data-testid="koreksi-failure">
            {failure.message}
          </p>
        )}
        {/* SPEC 7.38: apart from Save and smaller. Owner/admin cancel with "Batalkan sewa" on the lease page. */}
        {active && !actions.isAdmin && !failure?.partial && (
          <div className="mt-8 border-t-2 border-slate-200 pt-6">
            <Button variant="outline" className="border-red-700 text-red-700" onClick={() => setScreen('cancel')} disabled={saving}>
              Batalkan check-in ini
            </Button>
          </div>
        )}
      </div>
    </Modal>
  )
}

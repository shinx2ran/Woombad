import { useMemo, useRef, useState } from 'react'
import { clsx } from 'clsx'
import { CancelButton, Button, ConfirmBody, ConfirmFooter, DateShortcuts, Input, Modal, MoneyInput, useSimpleUi, useToast } from '../../components/ui'
import { dayWords, moneySentence } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import { depositBalance } from '../../domain/billing'
import { formatRupiah, todayISO } from '../../lib/format'
import type { Expense, Invoice, Lease, Payment } from '../../types/db'
import {
  CHARGE_CASH_METHODS,
  CHARGE_DATE_FUTURE_MESSAGE,
  CHARGE_DESCRIPTION_MAX,
  CHARGE_PRESETS,
  chargePayWithLabel,
  chargePresetText,
  chargeSavedText,
  chargeSummaryText,
  hasChargeErrors,
  validateCharge,
  type ChargePayWith,
  type ChargePreset,
} from './charges'
import { chargeAmountWarning, entryDateWarning } from '../../domain/stayCheck'
import { saveFailureText } from '../../lib/networkError'
import { StayConfirm } from './StayConfirm'
import { useStayConfirm } from './useStayConfirm'
import { ChargeSavedError, type LeaseActions } from './useLeaseActions'
import { ProofPhotoField } from '../proof/ProofPhotoField'
import { PROOF_REQUIRED_MESSAGE } from '../proof/proofUpload'

export interface ChargeModalProps {
  lease: Lease
  tenantName: string
  roomName: string
  /** every invoice of the org: numbers the charge */
  orgInvoices: Invoice[]
  /** payments and expenses (a superset is fine): the deposit held, for "Potong jaminan" */
  payments: Payment[]
  expenses: Expense[]
  actions: Pick<LeaseActions, 'addCharge' | 'proofRequired' | 'withProof'>
  /** cancel, a save, and also a ChargeSavedError (the charge exists then, so the sheet must not stay to save it again) */
  onClose: () => void
  /** opened from the check-out sheet, which comes back: no "Tersimpan" screen in between (SPEC 7.38) */
  partOfCheckout?: boolean
}

const choiceClass = (selected: boolean) =>
  clsx(
    'min-h-11 rounded-lg border px-2 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
    selected ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
  )

/**
 * Biaya tambahan (SPEC 7.31): a one-off charge on the lease (late check-out, damage, ...), not rent for a period, so the
 * paid-through date and the due date stay as they are. Paid now, from the deposit held, or later from the invoice list.
 * Every member may add one. Opened from Lainnya on the lease page ("Tambah biaya" in the short view, SPEC 7.38) and from
 * the Checkout dialog.
 */
export function ChargeModal({ lease, tenantName, roomName, orgInvoices, payments, expenses, actions, onClose, partOfCheckout }: ChargeModalProps) {
  const toast = useToast()
  const { simple, showSaved } = useSimpleUi()
  const [confirming, setConfirming] = useState(false)
  const lock = useSaveLock()
  const today = todayISO()
  const held = useMemo(() => depositBalance(lease, payments, expenses).held, [lease, payments, expenses])
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState(0)
  // a booking that has not started cannot be charged before its first day
  const [date, setDate] = useState(today < lease.start_date ? lease.start_date : today)
  const [payWith, setPayWith] = useState<ChargePayWith>('cash')
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [photo, setPhoto] = useState<File | null>(null)
  const descriptionRef = useRef<HTMLInputElement>(null)

  /** SPEC 7.38: the last save's failure, kept beside the button */
  const [failure, setFailure] = useState<string | null>(null)
  /** SPEC 7.38: the charge is stored but something after it failed: read beside the button, and nothing to save again */
  const [stored, setStored] = useState(false)
  /** SPEC 7.38: a zero too many (or a date far off, below) waits for its tick */
  const amountWarning = simple ? chargeAmountWarning(amount) : null
  const errors = validateCharge({ description, amount, date, leaseStart: lease.start_date, depositHeld: held, payWith })
  // the money of a charge paid now is received today: a later day is a slip (a booking that has not started is charged on its first day)
  if (simple && !errors.date && payWith !== null && date > today && date > lease.start_date) errors.date = CHARGE_DATE_FUTURE_MESSAGE
  // one to be paid later may be dated ahead, but a year typed wrong is a debt nobody asks for; the first day of a booking is no slip
  const dateWarning = simple && !errors.date && payWith === null && !(today < lease.start_date && date === lease.start_date) ? entryDateWarning('biaya', date, today) : null
  const slipCheck = useStayConfirm([amountWarning, dateWarning].filter((w) => w !== null))
  const summary = chargeSummaryText(amount, payWith, held, simple)
  const depositShort = held <= 0 || (amount > 0 && held < amount)

  const pickPreset = (preset: ChargePreset) => {
    setDescription(chargePresetText(preset))
    // 'Lainnya': the field is emptied for the owner's own words
    if (!chargePresetText(preset)) descriptionRef.current?.focus()
  }

  const save = async (confirmed = false) => {
    setTouched(true)
    if (hasChargeErrors(errors)) return setConfirming(false)
    if (!slipCheck.ok) {
      setConfirming(false)
      slipCheck.focus()
      return
    }
    // only a charge paid now records a payment (SPEC 7.36)
    if (payWith !== null && actions.proofRequired && !photo) return setConfirming(false)
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    try {
      const input = { description, amount, date }
      if (payWith !== null && photo) await actions.withProof('Biaya tambahan', photo, (proof) => actions.addCharge(lease, input, orgInvoices, payWith, proof))
      else await actions.addCharge(lease, input, orgInvoices, payWith)
      if (simple && !partOfCheckout) showSaved(`${chargeSavedText(amount, payWith)} Kamar ${roomName}.`)
      else toast.success(chargeSavedText(amount, payWith))
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal menyimpan biaya tambahan.'
      if (simple && err instanceof ChargeSavedError) {
        setStored(true)
        setFailure(message.replace('Bayar dari daftar tagihan.', partOfCheckout ? 'Biaya ini sekarang masuk tagihan yang belum dibayar.' : 'Tutup, lalu tekan “Terima pembayaran”.'))
      } else {
        toast.error(message)
        setFailure(saveFailureText(message))
        // the charge itself is saved: closing keeps it from being saved a second time
        if (err instanceof ChargeSavedError) onClose()
      }
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  const payChoice = (value: ChargePayWith, sub?: string, disabled?: boolean) => (
    <button
      key={value ?? 'later'}
      type="button"
      role="radio"
      aria-checked={payWith === value}
      disabled={disabled}
      onClick={() => setPayWith(value)}
      className={clsx(choiceClass(payWith === value), 'flex flex-col items-center justify-center leading-tight')}
    >
      <span>{chargePayWithLabel(value)}</span>
      {sub && <span className={clsx('text-xs font-normal', payWith === value ? 'text-brand-100' : 'text-slate-500')}>{sub}</span>}
    </button>
  )

  return (
    <Modal
      open
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : onClose}
      title={confirming ? 'Sudah benar?' : simple ? `Tambah biaya · Kamar ${roomName} · ${tenantName}` : `Biaya tambahan · Kamar ${roomName}`}
      size="sm"
      alert={simple && !confirming ? (failure ?? undefined) : undefined}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void save(true)} saving={saving} />
        ) : stored ? (
          <Button size="lg" onClick={onClose}>
            Tutup
          </Button>
        ) : (
          <>
            <CancelButton size="lg" onClick={onClose}>
              Batal
            </CancelButton>
            <Button size="lg" onClick={() => void save()} loading={saving} disabled={saving}>
              {simple ? 'Simpan biaya' : 'Simpan'}
            </Button>
          </>
        )
      }
    >
      {confirming ? (
        <ConfirmBody
          sentence={moneySentence({
            action: 'Biaya tambahan',
            room: roomName,
            tenant: tenantName,
            amount,
            method: payWith,
            // the money of a charge paid now is recorded today, whatever day the charge itself is for (addCharge)
            date: payWith === null ? date : today,
            extra: `Untuk: ${description.trim()}${payWith !== null && date !== today ? `, biaya tanggal ${dayWords(date)}` : ''}.`,
          })}
        />
      ) : (
      // stored: what was typed can still be read, not changed
      <div className="space-y-4" data-testid="charge-sheet" inert={stored}>
        <p className="text-sm text-slate-600">
          Biaya sekali untuk <strong className="text-slate-900">{tenantName}</strong>, bukan sewa: masa sewa dan jatuh tempo tidak berubah.
        </p>
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Pilihan cepat keterangan">
            {CHARGE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={description.trim() === preset}
                onClick={() => pickPreset(preset)}
                className={clsx(
                  'min-h-9 rounded-full border px-3 text-sm transition-colors',
                  description.trim() === preset ? 'border-brand-700 bg-brand-50 font-medium text-brand-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                )}
              >
                {preset}
              </button>
            ))}
          </div>
          <Input
            ref={descriptionRef}
            label="Keterangan"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={CHARGE_DESCRIPTION_MAX}
            placeholder="mis. kunci hilang"
            required
            error={touched ? errors.description : undefined}
          />
        </div>
        <MoneyInput label="Jumlah" value={amount} onChange={setAmount} required error={touched ? errors.amount : undefined} />
        <StayConfirm state={slipCheck} showError={touched} />
        <Input label="Tanggal" type="date" value={date} min={lease.start_date} onChange={(e) => setDate(e.target.value)} required error={errors.date} />
        <DateShortcuts value={date} onPick={setDate} min={lease.start_date} />
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-slate-700">Pembayaran</span>
          <div role="radiogroup" aria-label="Pembayaran" className="space-y-2">
            <div className="grid grid-cols-3 gap-2">{CHARGE_CASH_METHODS.map((m) => payChoice(m))}</div>
            <div className="grid grid-cols-2 gap-2">
              {payChoice('deposit', `dipegang ${formatRupiah(Math.max(0, held))}`, depositShort && payWith !== 'deposit')}
              {payChoice(null)}
            </div>
          </div>
          {errors.payWith && <p className="text-xs text-red-600">{errors.payWith}</p>}
        </div>
        {payWith !== null && <ProofPhotoField value={photo} onChange={setPhoto} required={actions.proofRequired} error={touched && actions.proofRequired ? PROOF_REQUIRED_MESSAGE : undefined} />}
        {summary && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700" data-testid="charge-summary">
            {summary}
          </p>
        )}
      </div>
      )}
    </Modal>
  )
}

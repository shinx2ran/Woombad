import { useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Minus, Plus } from 'lucide-react'
import { useDirtyWhile } from '../../app/dirtyState'
import { addDaysISO } from '../../domain/period'
import { terbilangRupiah } from '../../domain/terbilang'
import { formatNumber, normalizePhone, parseRupiah, todayISO } from '../../lib/format'
import { PERIOD_TYPES, PERIOD_TYPE_LABEL, PERIOD_UNIT_LABEL, type PeriodType, type Property, type WaitlistEntry } from '../../types/db'
import { StayConfirm } from '../leases/StayConfirm'
import { useStayConfirm } from '../leases/useStayConfirm'
import { KtpScanButton } from '../scanner/KtpScanButton'
import type { KtpScanValues } from '../scanner/ktpScanValues'
import { BigField, Choice, ScreenTop } from './SimpleParts'
import { FIELD_ERROR, FIELD_INPUT, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from './simpleClasses'
import { useRencanaActions } from './useRencanaActions'
import { compactNik, emptyWaitlistForm, entryToForm, validateWaitlistForm, type WaitlistForm } from './waitlist'
import { STEPPER_MAX, checkoutDayFor, dayText, waitlistWarnings } from './waitlistSimple'

/** 'Mau masuk kapan?'; null = not answered yet (a new entry: no day is assumed for her) */
type When = 'asap' | 'today' | 'tomorrow' | 'other' | null

function whenOf(form: WaitlistForm, today: string): When {
  if (form.asap) return 'asap'
  if (form.wantedFrom === today) return 'today'
  return form.wantedFrom === addDaysISO(today, 1) ? 'tomorrow' : 'other'
}

/** The add / change form of a "Hanya input" member (SPEC 7.7): one column, everything computed, a scan for name and NIK. */
export function SimpleWaitlistForm({
  entry,
  entries,
  propertyId,
  properties,
  onBack,
  onSaved,
}: {
  /** null = a new entry */
  entry: WaitlistEntry | null
  /** every entry, for "already waiting" */
  entries: readonly WaitlistEntry[]
  /** the kos a new entry starts with ('' = any) */
  propertyId: string
  properties: Property[]
  onBack: () => void
  onSaved: (entry: WaitlistEntry) => void
}) {
  const actions = useRencanaActions()
  const today = todayISO()
  useDirtyWhile(true)
  const [form, setForm] = useState<WaitlistForm>(() => (entry ? entryToForm(entry, today) : emptyWaitlistForm(today, propertyId)))
  const [when, setWhen] = useState<When>(() => (entry ? whenOf(form, today) : null))
  const [more, setMore] = useState(() => Boolean(form.maxPrice || form.roomNote))
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // a second tap before the button is drawn disabled must not save twice
  const busy = useRef(false)

  const set = <K extends keyof WaitlistForm>(key: K, value: WaitlistForm[K]) => setForm((f) => ({ ...f, [key]: value }))

  const validation = validateWaitlistForm(form)
  const errors = {
    name: validation.name ? 'Isi nama orangnya.' : undefined,
    phone: validation.phone ? 'Nomor HP belum benar. Contoh: 0812-3456-7890. Boleh juga dikosongkan.' : undefined,
    nik: validation.nik,
    when: when === null ? 'Pilih kapan mau masuk.' : undefined,
    wantedFrom: when === 'other' && validation.wantedFrom ? 'Pilih tanggal masuk.' : undefined,
  }
  const confirm = useStayConfirm(when === null ? [] : waitlistWarnings(form, entries, today, entry?.id))

  const pickWhen = (next: Exclude<When, null>) => {
    // opening the calendar without an answer yet: nothing is filled in for her
    const day = next === 'asap' || next === 'today' ? today : next === 'tomorrow' ? addDaysISO(today, 1) : when === null || when === 'asap' ? '' : form.wantedFrom
    setWhen(next)
    setForm((f) => ({ ...f, asap: next === 'asap', wantedFrom: day }))
  }

  const pickPeriod = (periodType: PeriodType) => {
    // 3 nights are not 3 months: another kind of stay starts at 1 again
    if (periodType !== form.periodType) setForm((f) => ({ ...f, periodType, quantity: 1 }))
  }

  const onScan = (values: KtpScanValues) =>
    setForm((f) => ({
      ...f,
      name: values.fullName || f.name,
      nik: values.nik || f.nik,
      // more than the document type was read
      tenantPrefill: Object.keys(values.prefill).some((k) => k !== 'id_type') ? values.prefill : f.tenantPrefill,
    }))

  const submit = async () => {
    if (busy.current) return
    setTouched(true)
    const first = (['name', 'phone', 'nik', 'when', 'wantedFrom'] as const).find((k) => errors[k])
    if (first) {
      const field = document.getElementById(`wl-${first}`)
      field?.focus()
      field?.scrollIntoView?.({ block: 'center' })
      return
    }
    if (!confirm.ok) {
      confirm.focus()
      return
    }
    busy.current = true
    setSaving(true)
    setFailure(null)
    try {
      onSaved(entry ? await actions.updateEntry(entry, form) : await actions.addEntry(form))
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Gagal menyimpan.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const unit = PERIOD_UNIT_LABEL[form.periodType]
  const checkout = when === null || form.asap ? null : checkoutDayFor(form.wantedFrom, form.periodType, form.quantity)
  const nikDigits = compactNik(form.nik)
  const phone = normalizePhone(form.phone)

  return (
    <div className="space-y-5" data-testid="waitlist-simple-form">
      <ScreenTop title={entry ? 'Ubah daftar tunggu' : 'Tambah daftar tunggu'} onBack={onBack} />

      <KtpScanButton engineLock="claude" current={{ fullName: form.name, nik: form.nik }} onResult={onScan} />
      {form.tenantPrefill && <p className="text-lg text-slate-800">KTP sudah difoto. Cocokkan nama dan NIK dengan kartunya.</p>}

      <BigField id="wl-name" label="Nama" error={touched ? errors.name : undefined}>
        <input id="wl-name" className={FIELD_INPUT} value={form.name} onChange={(e) => set('name', e.target.value)} autoComplete="off" autoCapitalize="words" />
      </BigField>

      <BigField id="wl-phone" label="Nomor HP" error={touched ? errors.phone : undefined} hint={phone ? undefined : 'Boleh dikosongkan.'}>
        <input id="wl-phone" type="tel" inputMode="tel" className={FIELD_INPUT} value={form.phone} onChange={(e) => set('phone', e.target.value)} autoComplete="off" />
      </BigField>

      <BigField
        id="wl-nik"
        label="NIK (boleh dikosongkan)"
        error={errors.nik && (touched || nikDigits.length >= 16) ? errors.nik : undefined}
        hint={
          nikDigits ? (
            <>
              <span className="block text-2xl font-semibold tracking-wide text-slate-900 tabular-nums" data-testid="wl-nik-check">
                {(nikDigits.match(/.{1,4}/g) ?? []).join(' ')}
              </span>
              {nikDigits.length} dari 16 angka. Cocokkan dengan KTP.
            </>
          ) : (
            '16 angka di KTP.'
          )
        }
      >
        <input id="wl-nik" inputMode="numeric" className={FIELD_INPUT} value={form.nik} onChange={(e) => set('nik', e.target.value)} autoComplete="off" maxLength={24} />
      </BigField>

      <div className="space-y-3">
        <p id="wl-when-label" className={FIELD_LABEL}>
          Mau masuk kapan?
        </p>
        <div id="wl-when" tabIndex={-1} role="radiogroup" aria-labelledby="wl-when-label" className="space-y-3">
          <Choice checked={when === 'asap'} onSelect={() => pickWhen('asap')}>
            Secepatnya
          </Choice>
          <Choice checked={when === 'today'} onSelect={() => pickWhen('today')}>
            Hari ini
          </Choice>
          <Choice checked={when === 'tomorrow'} onSelect={() => pickWhen('tomorrow')}>
            Besok
          </Choice>
          <Choice checked={when === 'other'} onSelect={() => pickWhen('other')}>
            Pilih tanggal
          </Choice>
        </div>
        {touched && errors.when && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.when}
          </p>
        )}
        {when === 'other' && (
          <BigField id="wl-wantedFrom" label="Tanggal masuk" error={touched ? errors.wantedFrom : undefined} hint={form.wantedFrom ? dayText(form.wantedFrom, today) : undefined}>
            <input id="wl-wantedFrom" type="date" className={FIELD_INPUT} value={form.wantedFrom} onChange={(e) => set('wantedFrom', e.target.value)} />
          </BigField>
        )}
      </div>

      <div className="space-y-3">
        <p id="wl-period-label" className={FIELD_LABEL}>
          Sewa
        </p>
        <div role="radiogroup" aria-labelledby="wl-period-label" className="space-y-3">
          {PERIOD_TYPES.map((type) => (
            <Choice key={type} checked={form.periodType === type} onSelect={() => pickPeriod(type)}>
              {PERIOD_TYPE_LABEL[type]}
            </Choice>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <p id="wl-quantity-label" className={FIELD_LABEL}>
          Berapa lama?
        </p>
        <div role="group" aria-labelledby="wl-quantity-label" className="flex items-center gap-3">
          <button
            type="button"
            aria-label={`Kurangi ${unit}`}
            className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border-2 border-slate-500 bg-white text-slate-900 disabled:cursor-not-allowed disabled:opacity-40"
            disabled={form.quantity <= 1}
            onClick={() => set('quantity', Math.max(1, form.quantity - 1))}
          >
            <Minus className="h-8 w-8" aria-hidden />
          </button>
          <p className="min-w-0 flex-1 text-center text-[28px] font-bold tabular-nums" aria-live="polite" data-testid="wl-quantity">
            {form.quantity} {unit}
          </p>
          <button
            type="button"
            aria-label={`Tambah ${unit}`}
            className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-brand-800 text-white disabled:cursor-not-allowed disabled:opacity-40"
            disabled={form.quantity >= STEPPER_MAX[form.periodType]}
            onClick={() => set('quantity', Math.min(STEPPER_MAX[form.periodType], form.quantity + 1))}
          >
            <Plus className="h-8 w-8" aria-hidden />
          </button>
        </div>
        <p className="text-2xl font-semibold" data-testid="wl-checkout">
          {checkout ? `Keluar ${dayText(checkout, today)}` : form.asap && when !== null ? 'Tanggal keluar dihitung saat check-in.' : 'Tanggal keluar muncul setelah tanggal masuk dipilih.'}
        </p>
      </div>

      <BigField id="wl-notes" label="Catatan">
        <textarea id="wl-notes" rows={3} className={`${FIELD_INPUT} h-auto py-3`} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
      </BigField>

      <button type="button" aria-expanded={more} className={SECONDARY_BUTTON} onClick={() => setMore((m) => !m)}>
        {more ? <ChevronUp className="h-6 w-6" aria-hidden /> : <ChevronDown className="h-6 w-6" aria-hidden />}
        Isian lain
      </button>
      {more && (
        <div className="space-y-5">
          <BigField
            id="wl-maxPrice"
            label={`Harga paling tinggi per ${unit}`}
            hint={form.maxPrice > 0 ? terbilangRupiah(form.maxPrice) : 'Boleh dikosongkan.'}
          >
            <input
              id="wl-maxPrice"
              inputMode="numeric"
              autoComplete="off"
              className={FIELD_INPUT}
              value={form.maxPrice > 0 ? formatNumber(form.maxPrice) : ''}
              onChange={(e) => set('maxPrice', Math.max(0, parseRupiah(e.target.value)))}
            />
          </BigField>
          <BigField id="wl-roomNote" label="Preferensi kamar">
            <input id="wl-roomNote" className={FIELD_INPUT} value={form.roomNote} onChange={(e) => set('roomNote', e.target.value)} autoComplete="off" />
          </BigField>
          {properties.length > 1 && (
            <BigField id="wl-kos" label="Kos">
              <select id="wl-kos" className={FIELD_INPUT} value={form.propertyId} onChange={(e) => set('propertyId', e.target.value)}>
                <option value="">Kos mana saja</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </BigField>
          )}
        </div>
      )}

      <div className="[&_[data-testid=stay-confirm]]:text-lg [&_input]:h-7 [&_input]:w-7 [&_label]:min-h-14 [&_p]:text-lg [&_p[role=alert]]:text-red-900">
        <StayConfirm state={confirm} showError={touched} />
      </div>

      {failure && (
        <p role="alert" className={FIELD_ERROR}>
          Belum tersimpan: {failure} Tekan Simpan sekali lagi.
        </p>
      )}
      <button type="button" className={PRIMARY_BUTTON} disabled={saving} onClick={() => void submit()}>
        {saving ? 'Menyimpan…' : 'Simpan daftar tunggu'}
      </button>
    </div>
  )
}

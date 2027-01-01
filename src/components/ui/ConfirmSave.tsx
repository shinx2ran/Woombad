/**
 * The question before a save that touches money, for a "Hanya input" member (SPEC 7.38): the whole entry in one
 * sentence, then "Ubah" or "Simpan". Shown inside the form's own dialog, so nothing typed is lost.
 */
import { useEffect, useRef, useState } from 'react'
import { useSheetStep } from './backSteps'
import { Button } from './Button'
import { SETTLE_MS } from './useSettled'

/** "Simpan" stands where the form's save button stood: a second tap of a double tap must not confirm. */
export const CONFIRM_ARM_MS = SETTLE_MS

/** how long a save runs before a "Hanya input" member is told to wait rather than tap again or close the app */
export const SLOW_NOTE_MS = 5000

export function SlowNote({ saving }: { saving: boolean }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!saving) return
    const timer = window.setTimeout(() => setSlow(true), SLOW_NOTE_MS)
    return () => {
      window.clearTimeout(timer)
      setSlow(false)
    }
  }, [saving])
  return slow ? (
    <p role="status" className="w-full text-center text-base font-semibold text-slate-900">
      Sinyal lambat, tunggu. Jangan tutup aplikasi.
    </p>
  ) : null
}

export function ConfirmBody({ sentence }: { sentence: string }) {
  // "Kembali" from here is "Ubah": nothing typed is lost
  useSheetStep()
  return (
    <p className="text-xl leading-relaxed text-slate-900" data-testid="confirm-sentence">
      {sentence}
    </p>
  )
}

export function ConfirmFooter({ onEdit, onSave, saving }: { onEdit: () => void; onSave: () => void; saving: boolean }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), CONFIRM_ARM_MS)
    return () => window.clearTimeout(timer)
  }, [])
  // one save per appearance, also for two taps before the button is drawn disabled
  const tapped = useRef(false)
  useEffect(() => {
    if (!saving) tapped.current = false
  }, [saving])
  return (
    <>
      <SlowNote saving={saving} />
      <Button variant="outline" onClick={onEdit} disabled={saving}>
        Ubah
      </Button>
      {/* not `disabled` while it waits: a grey button reads as "something is still missing" */}
      <Button
        aria-disabled={armed ? undefined : true}
        onClick={() => {
          if (!armed || tapped.current) return
          tapped.current = true
          onSave()
        }}
        loading={saving}
      >
        Simpan
      </Button>
    </>
  )
}

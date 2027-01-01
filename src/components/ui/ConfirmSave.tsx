/**
 * The question before a save that touches money, for a "Hanya input" member (SPEC 7.38): the whole entry in one
 * sentence, then "Ubah" or "Simpan". Shown inside the form's own dialog, so nothing typed is lost.
 */
import { useEffect, useRef, useState } from 'react'
import { Button } from './Button'
import { SETTLE_MS } from './useSettled'

/** "Simpan" stands where the form's save button stood: a second tap of a double tap must not confirm. */
export const CONFIRM_ARM_MS = SETTLE_MS

export function ConfirmBody({ sentence }: { sentence: string }) {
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
      <Button variant="outline" onClick={onEdit} disabled={saving}>
        Ubah
      </Button>
      <Button
        onClick={() => {
          if (tapped.current) return
          tapped.current = true
          onSave()
        }}
        loading={saving}
        disabled={!armed}
      >
        Simpan
      </Button>
    </>
  )
}

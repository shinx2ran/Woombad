import { useId, useState } from 'react'

/** the one tick under the warnings of a check-in */
export const STAY_CONFIRM_LABEL = 'Saya sudah periksa, tetap simpan'

export interface StayConfirmState {
  /** what the person is asked to check; empty = nothing to ask */
  messages: readonly string[]
  /** nothing to ask, or the box was ticked for exactly these warnings */
  ok: boolean
  confirmed: boolean
  setConfirmed: (yes: boolean) => void
  /** bring the question into view after a blocked save */
  focus: () => void
  /** id of the checkbox (StayConfirm) */
  inputId: string
}

/**
 * One tick for every warning of a form (the price question of SPEC 7.14 and domain/stayCheck). As the receipt tick of
 * Check-in cepat, it belongs to the very texts it was given for: any change of the warnings asks again.
 */
export function useStayConfirm(messages: readonly string[]): StayConfirmState {
  const signature = messages.join('\n')
  const [ticked, setTicked] = useState<string | null>(null)
  const inputId = useId()
  if (ticked !== null && ticked !== signature) setTicked(null)
  const confirmed = messages.length > 0 && ticked === signature
  return {
    messages,
    ok: messages.length === 0 || confirmed,
    confirmed,
    setConfirmed: (yes) => setTicked(yes ? signature : null),
    focus: () => {
      const input = document.getElementById(inputId)
      if (!input) return
      input.focus()
      input.scrollIntoView?.({ block: 'center' })
    },
    inputId,
  }
}

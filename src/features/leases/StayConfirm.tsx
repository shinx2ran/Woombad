import { AlertTriangle } from 'lucide-react'
import { STAY_CONFIRM_LABEL, type StayConfirmState } from './useStayConfirm'

/**
 * The amber block above Save of a check-in: every warning, and one large tick. Saving waits for the tick (or corrected
 * values); `showError` adds the reason after a blocked save. Renders nothing when there is nothing to ask.
 */
export function StayConfirm({ state, showError }: { state: StayConfirmState; showError?: boolean }) {
  if (state.messages.length === 0) return null
  return (
    <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="stay-confirm">
      {state.messages.map((message) => (
        <p key={message} className="flex items-start gap-1.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{message}</span>
        </p>
      ))}
      <label className="flex min-h-11 items-center gap-3 font-medium">
        <input
          id={state.inputId}
          type="checkbox"
          className="h-5 w-5 shrink-0"
          checked={state.confirmed}
          onChange={(e) => state.setConfirmed(e.target.checked)}
        />
        {STAY_CONFIRM_LABEL}
      </label>
      {showError && !state.ok && (
        <p className="text-xs font-medium text-red-700" role="alert">
          Centang bila isinya sudah diperiksa dan memang benar, atau perbaiki dulu.
        </p>
      )}
    </div>
  )
}

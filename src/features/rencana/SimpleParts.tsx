import type { ReactNode } from 'react'
import { ArrowLeft, Check } from 'lucide-react'
import { clsx } from 'clsx'
import { FIELD_ERROR, FIELD_LABEL } from './simpleClasses'

/** The same place on every screen: "Kembali" top-left, then what the screen is for. */
export function ScreenTop({ title, onBack }: { title: string; onBack?: () => void }) {
  return (
    <div className="space-y-3">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="flex min-h-14 items-center gap-2 rounded-xl border-2 border-slate-500 bg-white px-5 text-lg font-semibold text-slate-900 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-400"
        >
          <ArrowLeft className="h-6 w-6" aria-hidden /> Kembali
        </button>
      )}
      <h1 className="text-2xl font-bold break-words text-slate-900">{title}</h1>
    </div>
  )
}

/** Label above, the problem (or a hint) right below the field. */
export function BigField({ id, label, error, hint, children }: { id: string; label: string; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className={FIELD_ERROR}>
          {error}
        </p>
      ) : hint ? (
        <p className="text-lg text-slate-700">{hint}</p>
      ) : null}
    </div>
  )
}

/** One of a few large choices (a radio): the chosen one is filled and ticked, not only coloured. */
export function Choice({ checked, onSelect, children }: { checked: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={clsx(
        'flex min-h-14 w-full items-center justify-center gap-2 rounded-xl border-2 px-4 text-xl font-semibold focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-400',
        checked ? 'border-brand-800 bg-brand-800 text-white' : 'border-slate-500 bg-white text-slate-900',
      )}
    >
      {checked && <Check className="h-6 w-6 shrink-0" aria-hidden />}
      {children}
    </button>
  )
}

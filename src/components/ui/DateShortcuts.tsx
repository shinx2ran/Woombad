import { clsx } from 'clsx'
import { addDaysISO } from '../../domain/period'
import { todayISO } from '../../lib/format'
import { useSimpleUi } from './simpleUi'

/** "Hari ini" and "Besok" under a date field, for a "Hanya input" member only (SPEC 7.38); the picker stays. */
export function DateShortcuts({ value, onPick, tomorrow = false, min }: { value: string; onPick: (date: string) => void; tomorrow?: boolean; min?: string }) {
  const { simple } = useSimpleUi()
  if (!simple) return null
  const today = todayISO()
  const days = [{ label: 'Hari ini', date: today }, ...(tomorrow ? [{ label: 'Besok', date: addDaysISO(today, 1) }] : [])].filter((d) => !min || d.date >= min)
  // 12 px clear of the date field above (SPEC 7.38): a slipped tap meant for the field must not pick today
  return (
    <div className="mt-3 flex flex-wrap gap-3">
      {days.map((d) => (
        <button
          key={d.label}
          type="button"
          aria-pressed={value === d.date}
          onClick={() => onPick(d.date)}
          className={clsx('min-h-14 flex-1 rounded-lg border-2 px-4 text-lg font-semibold', value === d.date ? 'border-brand-800 bg-brand-800 text-white' : 'border-slate-500 bg-white text-slate-900')}
        >
          {d.label}
        </button>
      ))}
    </div>
  )
}

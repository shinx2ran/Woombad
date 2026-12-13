import { clsx } from 'clsx'
import { X } from 'lucide-react'
import { Card, CardHeader, Select } from '../../../components/ui'
import { formatMonth, formatRupiah } from '../../../lib/format'
import type { HistoryMonth } from '../../../domain/historyIncome'

export const ALL_YEARS = 'all'

/** "Per bulan": counted and excluded amounts per month of the chosen year; tapping a month filters the list below. */
export function HistoryMonthsCard({
  years,
  year,
  onYear,
  months,
  selectedMonth,
  onMonth,
}: {
  years: number[]
  /** 'all' or a year from `years` */
  year: string
  onYear: (year: string) => void
  months: HistoryMonth[]
  selectedMonth: string | null
  onMonth: (month: string | null) => void
}) {
  const total = months.reduce(
    (acc, m) => ({ count: acc.count + m.count, counted: acc.counted + m.countedAmount, excluded: acc.excluded + m.excludedAmount }),
    { count: 0, counted: 0, excluded: 0 },
  )
  const yearOptions = [...[...years].reverse().map((y) => ({ value: String(y), label: String(y) })), { value: ALL_YEARS, label: 'Semua tahun' }]
  return (
    <Card data-testid="history-months">
      <CardHeader
        title="Per bulan"
        subtitle="Ketuk satu bulan untuk menyaring Rincian di bawah."
        action={<Select aria-label="Tahun" options={yearOptions} value={year} onChange={(e) => onYear(e.target.value)} className="w-auto" />}
      />
      <div className="overflow-x-auto">
        <table className="w-full text-xs sm:text-sm">
          <thead className="bg-slate-50 text-left font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="px-3 py-2">Bulan</th>
              <th scope="col" className="px-2 py-2 text-right">Baris</th>
              <th scope="col" className="px-2 py-2 text-right">Dihitung</th>
              <th scope="col" className="px-3 py-2 text-right">Tidak dihitung</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {months.map((m) => {
              const selected = selectedMonth === m.key
              return (
                <tr
                  key={m.key}
                  data-testid={`history-month-${m.key}`}
                  aria-selected={selected}
                  onClick={() => onMonth(selected ? null : m.key)}
                  className={clsx('cursor-pointer hover:bg-brand-50/50', selected && 'bg-brand-50')}
                >
                  <td className="px-3 py-2.5 font-medium text-slate-900">
                    {/* the row handles the tap; the button is the keyboard and screen-reader stop */}
                    <button type="button" aria-pressed={selected} className="text-left">
                      {formatMonth(m.key)}
                    </button>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{m.count}</td>
                  <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums">{formatRupiah(m.countedAmount)}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-500">{formatRupiah(m.excludedAmount)}</td>
                </tr>
              )
            })}
            {months.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-slate-500">
                  Tidak ada baris pada pilihan ini.
                </td>
              </tr>
            )}
          </tbody>
          {months.length > 0 && (
            <tfoot className="bg-slate-50 font-medium">
              <tr data-testid="history-months-total">
                <td className="px-3 py-2.5">Total</td>
                <td className="px-2 py-2.5 text-right tabular-nums">{total.count}</td>
                <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums">{formatRupiah(total.counted)}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-500">{formatRupiah(total.excluded)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {selectedMonth !== null && (
        <div className="border-t border-slate-100 px-4 py-2">
          <button
            type="button"
            onClick={() => onMonth(null)}
            className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2.5 py-1 text-xs font-medium text-brand-800"
          >
            {formatMonth(selectedMonth)} <X className="h-3 w-3" aria-hidden /> <span className="sr-only">Hapus saringan bulan</span>
          </button>
        </div>
      )}
    </Card>
  )
}

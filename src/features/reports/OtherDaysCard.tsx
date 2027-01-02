import { Link } from 'react-router'
import { Badge, Card, CardBody, CardHeader } from '../../components/ui'
import { UNKNOWN_AUTHOR_LABEL, UNNAMED_MEMBER_LABEL } from '../../domain/cashCheck'
import { formatDate, formatRupiah } from '../../lib/format'
import { EXPENSE_CATEGORY_LABEL, PAYMENT_METHOD_LABEL, type Expense, type OrganizationMember, type Payment } from '../../types/db'
import type { LeaseNames } from './CashMemberCard'

/**
 * "Cek uang" (SPEC 7.38): money in and money out typed in on the chosen day but dated another day. It is counted in that other day's
 * figures above, so without this list it would not be seen on the day it was entered. Nothing when there is none.
 */
export function OtherDaysCard({ payments, expenses, members, names }: { payments: Payment[]; expenses: Expense[]; members: OrganizationMember[]; names: LeaseNames }) {
  if (payments.length === 0 && expenses.length === 0) return null
  const emails = new Map(members.map((m) => [m.user_id, m.email || UNNAMED_MEMBER_LABEL]))
  const who = (userId: string | null | undefined) => (userId && emails.get(userId)) || UNKNOWN_AUTHOR_LABEL
  return (
    <section aria-label="Dicatat hari ini untuk tanggal lain">
      <Card>
        <CardHeader title="Dicatat hari ini untuk tanggal lain" subtitle="Tidak ikut dalam total di atas: dihitung pada tanggalnya masing-masing" />
        <CardBody>
          <ul className="divide-y divide-slate-100">
            {payments.map((payment) => {
              const name = names.leaseName(payment.lease_id)
              const flag = names.cancelledMoney?.(payment.lease_id)
              return (
                <li key={payment.id} className="py-2.5" data-testid="other-day-payment">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-base text-slate-900">
                      {name && payment.lease_id ? (
                        <Link to={`/sewa/${payment.lease_id}`} className="font-medium text-brand-700 hover:underline">
                          {name}
                        </Link>
                      ) : (
                        <span className="font-medium">{name ?? 'Tanpa sewa'}</span>
                      )}
                    </p>
                    <span className="shrink-0 text-base font-semibold tabular-nums text-slate-900">{formatRupiah(payment.amount)}</span>
                  </div>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600">
                    <span>
                      {PAYMENT_METHOD_LABEL[payment.method]}, bertanggal <strong>{formatDate(payment.paid_at.slice(0, 10))}</strong>
                    </span>
                    <span className="break-all">{who(payment.created_by)}</span>
                    {flag && <Badge tone="danger">{flag}</Badge>}
                  </p>
                </li>
              )
            })}
            {expenses.map((expense) => (
              <li key={expense.id} className="py-2.5" data-testid="other-day-expense">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 text-base text-slate-900">
                    <span className="font-medium">Uang keluar: {EXPENSE_CATEGORY_LABEL[expense.category]}</span>
                    <span className="block break-words text-sm text-slate-500">{[names.leaseName(expense.lease_id), expense.description].filter(Boolean).join(' · ')}</span>
                  </p>
                  <span className="shrink-0 text-base font-semibold tabular-nums text-slate-900">−{formatRupiah(expense.amount)}</span>
                </div>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600">
                  <span>
                    Bertanggal <strong>{formatDate(expense.expense_date.slice(0, 10))}</strong>
                  </span>
                  <span className="break-all">{who(expense.created_by)}</span>
                </p>
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>
    </section>
  )
}

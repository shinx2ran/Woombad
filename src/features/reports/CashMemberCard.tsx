import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Badge, Card } from '../../components/ui'
import { formatDate, formatRupiah } from '../../lib/format'
import { paymentKindLabel } from '../../domain/billing'
import { expenseRecordedLate, wibDay, type CashGroup, type CashLine, type MemberSection } from '../../domain/cashCheck'
import { EXPENSE_CATEGORY_LABEL, type Expense, type Invoice, type Payment } from '../../types/db'
import { PaymentProof } from '../proof/PaymentProof'

/** What the lines need to name the room and tenant of a lease. */
export interface LeaseNames {
  /** 'Kamar A1 · Budi'; null when the lease is unknown */
  leaseName: (leaseId: string | null) => string | null
  /** 'dibatalkan, uang Rp X masih tercatat' for a cancelled stay with money on record, else null (SPEC 7.38) */
  cancelledMoney?: (leaseId: string | null) => string | null
  invoicesById: ReadonlyMap<string, Pick<Invoice, 'invoice_type'>>
}

function PaymentLine({ line, names, onMarkChecked }: { line: CashLine; names: LeaseNames; onMarkChecked: (p: Payment) => Promise<void> }) {
  const { payment, late } = line
  const name = names.leaseName(payment.lease_id)
  const flag = names.cancelledMoney?.(payment.lease_id)
  return (
    <li className="py-2" data-testid="cash-line">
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
        {paymentKindLabel(payment, names.invoicesById)}
        {late && <Badge tone="warning">dicatat belakangan ({formatDate(wibDay(payment.created_at), 'd MMM')})</Badge>}
        {flag && <Badge tone="danger">{flag}</Badge>}
      </p>
      {payment.notes && <p className="break-words text-sm text-slate-500">{payment.notes}</p>}
      <PaymentProof payment={payment} onMarkChecked={() => onMarkChecked(payment)} />
    </li>
  )
}

function Block({ title, total, children }: { title: string; total?: number; children: ReactNode }) {
  return (
    <div className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        {total !== undefined && <span className="shrink-0 text-lg font-bold tabular-nums text-slate-900">{formatRupiah(total)}</span>}
      </div>
      {children}
    </div>
  )
}

function Lines({ group, names, onMarkChecked }: { group: CashGroup; names: LeaseNames; onMarkChecked: (p: Payment) => Promise<void> }) {
  return (
    <ul className="divide-y divide-slate-100">
      {group.lines.map((line) => (
        <PaymentLine key={line.payment.id} line={line} names={names} onMarkChecked={onMarkChecked} />
      ))}
    </ul>
  )
}

function ExpenseLine({ expense, names }: { expense: Expense; names: LeaseNames }) {
  return (
    <li className="flex items-start justify-between gap-3 py-2" data-testid="cash-expense">
      <div className="min-w-0">
        <p className="text-base text-slate-900">{EXPENSE_CATEGORY_LABEL[expense.category]}</p>
        <p className="break-words text-sm text-slate-500">{[names.leaseName(expense.lease_id), expense.description].filter(Boolean).join(' · ')}</p>
        {expenseRecordedLate(expense) && <Badge tone="warning">dicatat belakangan ({formatDate(wibDay(expense.created_at), 'd MMM')})</Badge>}
      </div>
      <span className="shrink-0 text-base font-semibold tabular-nums text-slate-900">{formatRupiah(expense.amount)}</span>
    </li>
  )
}

const empty = (text: string) => <p className="py-1 text-sm text-slate-500">{text}</p>

/** "Cek uang": everything one member recorded on the chosen day. */
export function CashMemberCard({ section, names, onMarkChecked }: { section: MemberSection; names: LeaseNames; onMarkChecked: (p: Payment) => Promise<void> }) {
  const { cash, transfer, qris, depositUsed, other } = section
  return (
    <section aria-label={section.label}>
      <Card className="divide-y divide-slate-200">
        <h2 className="break-all px-4 py-3 text-lg font-semibold text-slate-900">{section.label}</h2>

        <Block title="Tunai diterima" total={cash.total}>
          {cash.lines.length === 0 ? empty('Tidak ada tunai.') : <Lines group={cash} names={names} onMarkChecked={onMarkChecked} />}
        </Block>

        <Block title="Transfer & QRIS">
          <p className="text-sm text-slate-500">Cocokkan dengan mutasi rekening.</p>
          {transfer.lines.length === 0 && qris.lines.length === 0 && empty('Tidak ada transfer atau QRIS.')}
          {[
            { title: 'Transfer', group: transfer },
            { title: 'QRIS', group: qris },
          ]
            .filter(({ group }) => group.lines.length > 0)
            .map(({ title, group }) => (
              <div key={title} className="mt-2">
                <p className="flex justify-between gap-3 rounded-lg bg-slate-50 px-2 py-1 text-base font-semibold text-slate-900">
                  <span>{title}</span>
                  <span className="tabular-nums">{formatRupiah(group.total)}</span>
                </p>
                <Lines group={group} names={names} onMarkChecked={onMarkChecked} />
              </div>
            ))}
        </Block>

        {depositUsed.lines.length > 0 && (
          <Block title="Potong jaminan" total={depositUsed.total}>
            <p className="text-sm text-slate-500">Diambil dari deposit yang sudah dipegang. Bukan tunai.</p>
            <Lines group={depositUsed} names={names} onMarkChecked={onMarkChecked} />
          </Block>
        )}

        {other.lines.length > 0 && (
          <Block title="Lainnya" total={other.total}>
            <p className="text-sm text-slate-500">Tidak dihitung sebagai tunai.</p>
            <Lines group={other} names={names} onMarkChecked={onMarkChecked} />
          </Block>
        )}

        <Block title="Uang keluar dicatat" total={section.expenseTotal}>
          {section.expenses.length === 0 ? (
            empty('Tidak ada uang keluar.')
          ) : (
            <ul className="divide-y divide-slate-100">
              {section.expenses.map((e) => (
                <ExpenseLine key={e.id} expense={e} names={names} />
              ))}
            </ul>
          )}
        </Block>

        <div className="rounded-b-xl bg-brand-50 px-4 py-3" data-testid="cash-hand-over">
          <p className="text-sm font-medium text-slate-700">Tunai yang harus disetor bila semua uang keluar ini dibayar tunai</p>
          <p className="text-2xl font-bold tabular-nums text-slate-900">{formatRupiah(section.cashToHandOver)}</p>
          {section.cashToHandOver < 0 && <p className="text-sm font-medium text-amber-800">Uang keluar lebih besar daripada tunai yang diterima.</p>}
          <p className="mt-1 text-xs text-slate-600">
            Tunai diterima dikurangi uang keluar. Pengeluaran tidak mencatat cara bayarnya: tambahkan lagi yang dibayar lewat transfer atau dari uang lain.
          </p>
        </div>
      </Card>
    </section>
  )
}

import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ArrowLeft, ChevronLeft, ChevronRight, History, ShieldOff } from 'lucide-react'
import { Button, Card, CardBody, EmptyState, ErrorState, Input, LoadingState, PageHeader, useToast } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { useTable } from '../../hooks/useTable'
import { formatDate, formatRupiah } from '../../lib/format'
import { addDaysISO } from '../../domain/period'
import { dayCashCheck, expensesForOtherDays, moneyStillRecorded, recordedForOtherDays } from '../../domain/cashCheck'
import type { Payment } from '../../types/db'
import { useLeaseActions } from '../leases/useLeaseActions'
import { wibTodayISO } from '../settings/audit/auditFilter'
import type { RefResolver } from '../settings/audit/auditSummary'
import { CashMemberCard } from './CashMemberCard'
import { OtherDaysCard } from './OtherDaysCard'
import { isISODate } from './reportRange'
import { StaffCorrectionsCard } from './StaffCorrectionsCard'

/** "Cek uang" (owner/admin): the money each member recorded on one day, and what staff corrected. */
export function CashCheckPage() {
  const { role } = useOrg()
  if (role === 'staff') {
    return (
      <>
        <PageHeader title="Cek uang" />
        <EmptyState
          icon={<ShieldOff className="h-10 w-10" />}
          title="Tidak memiliki akses"
          description="Cek uang hanya dapat dilihat oleh pemilik dan admin."
          action={
            <Link to="/dashboard" className="text-sm font-medium text-brand-700 hover:underline">
              Kembali ke dashboard
            </Link>
          }
        />
      </>
    )
  }
  return <CashCheck />
}

function CashCheck() {
  const { properties, financePropertyIds } = useOrg()
  const toast = useToast()
  const actions = useLeaseActions()
  const payments = useTable('payments')
  const expenses = useTable('expenses')
  const invoices = useTable('invoices')
  const leases = useTable('leases')
  const rooms = useTable('rooms')
  const tenants = useTable('tenants')
  const members = useTable('organization_members', { orderBy: { column: 'created_at', ascending: true } })

  // the day lives in the address, so coming back from a lease keeps it; today is the plain address
  const [params, setParams] = useSearchParams()
  const today = wibTodayISO()
  const asked = params.get('tanggal')
  const day = isISODate(asked) ? asked : today
  const setDay = (next: string) => setParams(next === today ? {} : { tanggal: next }, { replace: true })

  const check = useMemo(
    () =>
      payments.data && expenses.data && members.data
        ? dayCashCheck({ day, payments: payments.data, expenses: expenses.data, members: members.data, propertyIds: financePropertyIds })
        : null,
    [day, payments.data, expenses.data, members.data, financePropertyIds],
  )

  const names = useMemo(() => {
    const roomNames = new Map((rooms.data ?? []).map((r) => [r.id, r.name]))
    const tenantNames = new Map((tenants.data ?? []).map((t) => [t.id, t.full_name]))
    const propertyNames = new Map(properties.map((p) => [p.id, p.name]))
    const leaseById = new Map((leases.data ?? []).map((l) => [l.id, l]))
    const leaseName = (leaseId: string | null): string | null => {
      const lease = leaseId ? leaseById.get(leaseId) : undefined
      if (!lease) return null
      const room = roomNames.get(lease.room_id)
      return [room ? `Kamar ${room}` : null, tenantNames.get(lease.tenant_id)].filter(Boolean).join(' · ') || null
    }
    const resolve: RefResolver = (column, id) => {
      if (column === 'room_id') return roomNames.get(id) ?? null
      if (column === 'tenant_id') return tenantNames.get(id) ?? null
      if (column === 'property_id') return propertyNames.get(id) ?? null
      return null
    }
    // SPEC 7.38: a cancelled stay that still has money on record is said wherever it is named
    const cancelledMoney = (leaseId: string | null): string | null => {
      if (!leaseId || leaseById.get(leaseId)?.status !== 'cancelled') return null
      const amount = moneyStillRecorded(leaseId, payments.data ?? [], expenses.data ?? [])
      return amount > 0 ? `dibatalkan, uang ${formatRupiah(amount)} masih tercatat` : null
    }
    return { leaseName, resolve, cancelledMoney, invoicesById: new Map((invoices.data ?? []).map((i) => [i.id, i])) }
  }, [rooms.data, tenants.data, properties, leases.data, invoices.data, payments.data, expenses.data])

  const queries = [payments, expenses, invoices, leases, rooms, tenants, members]
  // fatal only without data: a failed background refresh keeps the page as it is
  const error = queries.find((q) => q.isError && q.data === undefined)?.error
  const isPending = queries.some((q) => q.isPending)

  const markChecked = (payment: Payment) =>
    actions.markProofChecked(payment, payments.data ?? []).catch((err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Gagal menandai bukti.')
    })

  return (
    <>
      <PageHeader
        title="Cek uang"
        subtitle="Hitung tunai yang disetor, cocokkan transfer, dan lihat koreksi staf."
        actions={
          <>
            <Link to="/laporan/riwayat-staf" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
              <History className="h-4 w-4 text-brand-600" aria-hidden /> Riwayat staf
            </Link>
            <Link to="/laporan" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
              <ArrowLeft className="h-4 w-4" aria-hidden /> Laporan
            </Link>
          </>
        }
      />

      <div className="mx-auto max-w-2xl space-y-4">
        <Card>
          <CardBody>
            <div className="flex items-end gap-2">
              <Button variant="outline" aria-label="Hari sebelumnya" onClick={() => setDay(addDaysISO(day, -1))} className="shrink-0">
                <ChevronLeft className="h-5 w-5" aria-hidden />
              </Button>
              <div className="min-w-0 flex-1">
                <Input label="Tanggal" type="date" value={day} onChange={(e) => isISODate(e.target.value) && setDay(e.target.value)} />
              </div>
              <Button variant="outline" aria-label="Hari berikutnya" onClick={() => setDay(addDaysISO(day, 1))} className="shrink-0">
                <ChevronRight className="h-5 w-5" aria-hidden />
              </Button>
            </div>
            <p className="mt-2 text-center text-base font-medium text-slate-900" data-testid="cash-day">
              {formatDate(day, 'EEEE, d MMMM yyyy')}
              {day === today ? ' (hari ini)' : ''}
            </p>
          </CardBody>
        </Card>

        {error ? (
          <ErrorState error={error} />
        ) : isPending || !check || !members.data ? (
          <LoadingState label="Menghitung uang hari ini…" />
        ) : (
          <>
            <Card data-testid="cash-totals">
              <CardBody>
                <h2 className="text-base font-semibold text-slate-900">Total hari ini</h2>
                <dl className="mt-1 space-y-1">
                  {[
                    ['Tunai', check.totals.cash],
                    ['Transfer', check.totals.transfer],
                    ['QRIS', check.totals.qris],
                  ].map(([label, amount]) => (
                    <div key={label} className="flex items-baseline justify-between gap-3">
                      <dt className="text-base text-slate-600">{label}</dt>
                      <dd className="text-xl font-bold tabular-nums text-slate-900">{formatRupiah(amount as number)}</dd>
                    </div>
                  ))}
                </dl>
              </CardBody>
            </Card>

            {check.sharedExpensesExcluded > 0 && (
              <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                Pengeluaran bersama (tanpa kos) {formatRupiah(check.sharedExpensesExcluded)} tidak dihitung karena Anda memilih satu kos. Pilih “Semua kos”
                sebelum menghitung setoran.
              </p>
            )}

            {check.sections.length === 0 ? (
              <EmptyState title="Belum ada catatan uang" description="Tidak ada pembayaran atau pengeluaran bertanggal hari ini." />
            ) : (
              check.sections.map((section) => (
                <CashMemberCard key={section.userId ?? 'unknown'} section={section} names={names} onMarkChecked={markChecked} />
              ))
            )}

            <OtherDaysCard
              payments={recordedForOtherDays(payments.data ?? [], day, financePropertyIds)}
              expenses={expensesForOtherDays(expenses.data ?? [], day, financePropertyIds)}
              members={members.data}
              names={names}
            />

            <StaffCorrectionsCard day={day} members={members.data} resolve={names.resolve} leaseName={names.leaseName} cancelledMoney={names.cancelledMoney} />
          </>
        )}
      </div>
    </>
  )
}

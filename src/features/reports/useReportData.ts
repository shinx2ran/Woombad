import { useMemo } from 'react'
import { useOrg } from '../../hooks/useOrg'
import { useTable } from '../../hooks/useTable'
import type { DateRange, Granularity, RangePreset } from '../../domain/period'
import { comparableRanges } from '../../domain/period'
import { sumUnbilledLate, unbilledLateRent, type UnbilledLate } from '../../domain/billing'
import {
  cashflowSeries,
  comparePeriods,
  countedHistoryInRange,
  expensesByCategory,
  matchesProperty,
  outstandingInvoices,
  profitByProperty,
  revenueByMethod,
  summarizeFinance,
  type FinanceSummary,
  type OutstandingItem,
} from '../../domain/finance'
import { occupancySeries, roomOccupancy, type OccupancySnapshot } from '../../domain/occupancy'
import { rentIncomeByRoom, rentIncomeByType, type RentByRoom, type RentByType } from '../../domain/rentReport'
import type { Expense, HistoryIncome, Invoice, Lease, Payment, Property, Room, Tenant } from '../../types/db'
import type { ReportPreset } from './reportRange'
import { useHistoryIncome } from './useHistoryIncome'

export interface ReceivableRow extends OutstandingItem {
  lease: Lease | undefined
  tenant: Tenant | undefined
  room: Room | undefined
  property: Property | undefined
}

/** Rent that is late but not invoiced yet (SPEC 7.33.7), with the names the table shows. */
export interface UnbilledRow extends UnbilledLate {
  tenant: Tenant | undefined
  room: Room | undefined
  property: Property | undefined
}

export interface ReportData {
  payments: Payment[]
  expenses: Expense[]
  invoices: Invoice[]
  leases: Lease[]
  rooms: Room[]
  tenants: Tenant[]
  /** SPEC 7.34: every history row of the organisation (empty when the table could not be loaded) */
  history: HistoryIncome[]
  /** the history table could not be loaded: the figures below do not include history */
  historyFailed: boolean
  /** the organisation has at least one history row */
  hasHistory: boolean
  /** history rows that count in the report range under the kos filter (also inside `summary.historyRevenue`) */
  historyInRange: { amount: number; count: number }
  /** properties visible under the global kos filter */
  visibleProperties: Property[]
  summary: FinanceSummary
  /**
   * Summary of the part of the current range that is comparable with `previousSummary`: when the period is
   * still running (isPartial) this covers range.start..today, otherwise it is identical to `summary`.
   * Use it for every "vs periode lalu" delta so both sides cover the same number of elapsed days.
   */
  currentSummary: FinanceSummary
  previousSummary: FinanceSummary
  comparison: ReturnType<typeof comparePeriods>
  isPartial: boolean
  previousRange: DateRange
  cashflow: ReturnType<typeof cashflowSeries>
  byCategory: ReturnType<typeof expensesByCategory>
  byProperty: ReturnType<typeof profitByProperty>
  byMethod: ReturnType<typeof revenueByMethod>
  occupancy: ReturnType<typeof occupancySeries>
  occupancyNow: OccupancySnapshot
  occupancyPrevious: OccupancySnapshot
  receivables: ReceivableRow[]
  /** SPEC 7.33.7: as of today, whatever the report range; kept apart from `receivables` and from every invoice figure */
  unbilledLate: UnbilledRow[]
  unbilledTotal: { amount: number; leases: number }
  /** SPEC 7.33.9: Pendapatan sewa of the range per jenis sewa; the total equals `summary.rentRevenue` */
  rentByType: RentByType
  /** SPEC 7.33.9: the same rent per room of the filtered kos, with the occupied nights; the total equals `summary.rentRevenue` */
  rentByRoom: RentByRoom
}

/**
 * Loads every table the report needs and derives all figures with the pure functions in src/domain.
 * Finance/export/occupancy functions receive `financePropertyIds` (never `propertyFilterIds`).
 */
export function useReportData(range: DateRange, preset: ReportPreset, granularity: Granularity, today: string) {
  const { properties, propertyFilterIds, financePropertyIds, selectedPropertyId } = useOrg()
  const payments = useTable('payments')
  const expenses = useTable('expenses')
  const invoices = useTable('invoices')
  const leases = useTable('leases')
  const rooms = useTable('rooms')
  const tenants = useTable('tenants')
  // a failed history query must not block the report: the figures are then shown without it, with a warning
  const history = useHistoryIncome()

  const queries = [payments, expenses, invoices, leases, rooms, tenants]
  const isPending = queries.some((q) => q.isPending) || history.isPending
  const error = queries.find((q) => q.isError)?.error

  const data = useMemo<ReportData | null>(() => {
    if (!payments.data || !expenses.data || !invoices.data || !leases.data || !rooms.data || !tenants.data) return null
    const pay = payments.data
    const exp = expenses.data
    const inv = invoices.data
    const lea = leases.data
    const his = history.rows
    const visibleProperties = properties.filter((p) => propertyFilterIds.includes(p.id))
    const visibleRooms = rooms.data.filter((r) => propertyFilterIds.includes(r.property_id))

    const summary = summarizeFinance(pay, exp, inv, range, financePropertyIds, today, his, lea)
    const rangePreset: RangePreset | undefined = preset === 'custom' ? undefined : preset
    const cmp = comparableRanges(range, today, rangePreset)
    const currentCmp = cmp.isPartial ? summarizeFinance(pay, exp, inv, cmp.current, financePropertyIds, today, his, lea) : summary
    const previousSummary = summarizeFinance(pay, exp, inv, cmp.previous, financePropertyIds, today, his, lea)
    const comparison = comparePeriods(currentCmp, previousSummary)

    const byProperty = profitByProperty(pay, exp, visibleProperties, range, his).filter(
      (row) => row.propertyId !== 'shared' || selectedPropertyId === 'all',
    )

    const propertyById = new Map(properties.map((p) => [p.id, p]))
    const roomById = new Map(rooms.data.map((r) => [r.id, r]))
    const tenantById = new Map(tenants.data.map((t) => [t.id, t]))
    const leaseById = new Map(lea.map((l) => [l.id, l]))
    const receivables: ReceivableRow[] = outstandingInvoices(inv, pay, today, financePropertyIds, lea)
      .filter((item) => item.invoice.due_date <= range.end)
      .map((item) => {
        const lease = leaseById.get(item.invoice.lease_id)
        const room = lease ? roomById.get(lease.room_id) : undefined
        return {
          ...item,
          lease,
          room,
          tenant: lease ? tenantById.get(lease.tenant_id) : undefined,
          property: propertyById.get(room?.property_id ?? item.invoice.property_id),
        }
      })

    const unbilledLate: UnbilledRow[] = unbilledLateRent(
      lea.filter((l) => matchesProperty(l.property_id, financePropertyIds)),
      inv,
      pay,
      today,
    ).map((item) => {
      const room = roomById.get(item.lease.room_id)
      return { ...item, room, tenant: tenantById.get(item.lease.tenant_id), property: propertyById.get(room?.property_id ?? item.lease.property_id) }
    })

    const historyCounted = countedHistoryInRange(his, range, financePropertyIds)

    return {
      payments: pay,
      expenses: exp,
      invoices: inv,
      leases: lea,
      rooms: rooms.data,
      tenants: tenants.data,
      history: his,
      historyFailed: history.failed,
      hasHistory: his.length > 0,
      historyInRange: { amount: historyCounted.reduce((sum, h) => sum + h.amount, 0), count: historyCounted.length },
      visibleProperties,
      summary,
      currentSummary: currentCmp,
      previousSummary,
      comparison,
      isPartial: cmp.isPartial,
      previousRange: cmp.previous,
      cashflow: cashflowSeries(pay, exp, range, granularity, financePropertyIds, his),
      byCategory: expensesByCategory(exp, range, financePropertyIds),
      byProperty,
      byMethod: revenueByMethod(pay, range, financePropertyIds),
      occupancy: occupancySeries(visibleRooms, lea, range, granularity),
      occupancyNow: roomOccupancy(visibleRooms, lea, today),
      occupancyPrevious: roomOccupancy(visibleRooms, lea, cmp.previous.end),
      receivables,
      unbilledLate,
      unbilledTotal: sumUnbilledLate(unbilledLate),
      rentByType: rentIncomeByType(pay, inv, lea, range, financePropertyIds),
      rentByRoom: rentIncomeByRoom(pay, inv, lea, visibleRooms, range, today, financePropertyIds),
    }
  }, [
    payments.data,
    expenses.data,
    invoices.data,
    leases.data,
    rooms.data,
    tenants.data,
    history.rows,
    history.failed,
    properties,
    propertyFilterIds,
    financePropertyIds,
    selectedPropertyId,
    range,
    preset,
    granularity,
    today,
  ])

  return { data, isPending, error }
}

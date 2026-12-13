// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { FinanceSummary } from '../../domain/finance'
import { KpiGrid } from './KpiGrid'
import type { ReportData } from './useReportData'

const summary = (over: Partial<FinanceSummary> = {}): FinanceSummary => ({
  revenue: 6_100_000, rentRevenue: 3_000_000, otherRevenue: 0, historyRevenue: 0, rentRefunds: 0, expenses: 0, netProfit: 6_100_000, margin: 1,
  depositsReceived: 0, depositsApplied: 0, depositRefunds: 0, depositsHeld: 0, sharedExpensesExcluded: 0, billed: 0, collected: 0, collectionRate: null,
  rentReceived: 0, outstanding: 0, overdue: 0, notYetDue: 0, paymentCount: 1, expenseCount: 0, ...over,
})
const dataWith = (s: FinanceSummary) =>
  ({
    summary: s, currentSummary: s, previousSummary: summary(), isPartial: false, unbilledTotal: { amount: 0, leases: 0 },
    comparison: { revenueDelta: 0, expensesDelta: 0, netDelta: 0 },
    occupancyNow: { rate: 0, occupied: 0, available: 0, reserved: 0, maintenance: 0 }, occupancyPrevious: { rate: 0 },
  }) as unknown as ReportData

afterEach(cleanup)

describe('KpiGrid: Pendapatan card and data historis (SPEC 7.34.3)', () => {
  it('adds "· Historis Rp ..." after Lain only when historyRevenue is not 0', () => {
    const withHistory = render(<KpiGrid data={dataWith(summary({ historyRevenue: 3_100_000 }))} />)
    expect(withHistory.container.textContent).toContain('Sewa Rp 3.000.000 · Lain Rp 0 · Historis Rp 3.100.000')
    cleanup()
    const plain = render(<KpiGrid data={dataWith(summary())} />)
    expect(plain.container.textContent).toContain('Sewa Rp 3.000.000 · Lain Rp 0')
    expect(plain.container.textContent).not.toContain('Historis')
  })
})

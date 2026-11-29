import { describe, expect, it } from 'vitest'
import type { Expense, Lease, Payment } from '../../types/db'
import {
  DELETE_DENIED_MESSAGE,
  ORDERED_CATEGORIES,
  SHARED_VALUE,
  UPDATE_DENIED_MESSAGE,
  canEditExpenses,
  categoryOptionLabel,
  depositHeldForRefund,
  depositRefundError,
  depositRefundGuard,
  depositRefundSummary,
  earlierRentRefunds,
  expenseDeltaText,
  filterExpenses,
  groupByDate,
  isExpenseVisible,
  operatingExpenseRows,
  rangeLabel,
  rentRefundNote,
  sameDayInMonth,
  saveErrorMessage,
  shortRupiah,
  splitEvenly,
  splitExpenseRows,
  validateExpenseForm,
} from './expenseUtils'

function mkExpense(partial: Partial<Expense> & { id: string }): Expense {
  return {
    org_id: 'org',
    property_id: 'A',
    lease_id: null,
    category: 'utilities',
    amount: 100_000,
    expense_date: '2026-10-05',
    description: 'Listrik',
    vendor: null,
    receipt_path: null,
    created_by: null,
    created_at: '2026-10-05T00:00:00Z',
    updated_at: '2026-10-05T00:00:00Z',
    ...partial,
  }
}

describe('categories', () => {
  it('puts refund categories last', () => {
    expect(ORDERED_CATEGORIES.slice(-2)).toEqual(['deposit_refund', 'rent_refund'])
    expect(ORDERED_CATEGORIES).toHaveLength(9)
  })
  it('labels refunds with the hint', () => {
    expect(categoryOptionLabel('rent_refund')).toBe('Pengembalian Sewa — bukan biaya operasional')
    expect(categoryOptionLabel('wages')).toBe('Gaji & Upah')
  })
})

describe('isExpenseVisible / filterExpenses', () => {
  const rows = [
    mkExpense({ id: '1', property_id: 'A', expense_date: '2026-10-03', created_at: '2026-10-03T01:00:00Z' }),
    mkExpense({ id: '2', property_id: 'B', expense_date: '2026-10-05' }),
    mkExpense({ id: '3', property_id: null, expense_date: '2026-10-05', category: 'wages', created_at: '2026-10-05T09:00:00Z' }),
    mkExpense({ id: '4', property_id: 'A', expense_date: '2026-09-30' }),
  ]
  const range = { start: '2026-10-01', end: '2026-10-31' }

  it('shows shared rows only for "Semua kos"', () => {
    expect(isExpenseVisible(rows[2], ['A', 'B'], true)).toBe(true)
    expect(isExpenseVisible(rows[2], ['A'], false)).toBe(false)
    expect(isExpenseVisible(rows[0], ['A'], false)).toBe(true)
    expect(isExpenseVisible(rows[0], ['B'], false)).toBe(false)
  })

  it('filters by range, property and category and sorts newest first', () => {
    const out = filterExpenses(rows, { range, propertyFilterIds: ['A', 'B'], showShared: true, categories: [] })
    expect(out.map((r) => r.id)).toEqual(['3', '2', '1'])
    const onlyA = filterExpenses(rows, { range, propertyFilterIds: ['A'], showShared: false, categories: [] })
    expect(onlyA.map((r) => r.id)).toEqual(['1'])
    const wages = filterExpenses(rows, { range, propertyFilterIds: ['A', 'B'], showShared: true, categories: ['wages'] })
    expect(wages.map((r) => r.id)).toEqual(['3'])
  })

  it('groups by date with totals', () => {
    const out = filterExpenses(rows, { range, propertyFilterIds: ['A', 'B'], showShared: true, categories: [] })
    const groups = groupByDate(out)
    expect(groups.map((g) => g.date)).toEqual(['2026-10-05', '2026-10-03'])
    expect(groups[0].total).toBe(200_000)
    expect(groups[0].rows).toHaveLength(2)
  })
})

describe('labels', () => {
  it('formats a month and a custom range', () => {
    expect(rangeLabel({ start: '2026-03-01', end: '2026-03-31' }, true)).toBe('Maret 2026')
    expect(rangeLabel({ start: '2026-03-01', end: '2026-03-15' }, false)).toBe('1 Mar 2026 – 15 Mar 2026')
  })
  it('abbreviates rupiah', () => {
    expect(shortRupiah(1_250_000)).toBe('1,3 jt')
    expect(shortRupiah(1_200_000)).toBe('1,2 jt')
    expect(shortRupiah(2_000_000)).toBe('2 jt')
    expect(shortRupiah(850_000)).toBe('850 rb')
    expect(shortRupiah(2_500_000_000)).toBe('2,5 M')
    expect(shortRupiah(500)).toBe('500')
    expect(shortRupiah(-1_500_000)).toBe('-1,5 jt')
  })
  it('builds delta sentences', () => {
    expect(expenseDeltaText(1_200_000, 1_000_000, 'bulan lalu', false)).toEqual({
      text: '▲ Rp 200.000 (+20%) vs bulan lalu',
      tone: 'negative',
    })
    expect(expenseDeltaText(800_000, 1_000_000, 'bulan lalu', true)).toEqual({
      text: '▼ Rp 200.000 (-20%) vs bulan lalu (s/d tanggal yang sama)',
      tone: 'positive',
    })
    expect(expenseDeltaText(0, 0, 'bulan lalu', false).tone).toBe('neutral')
    expect(expenseDeltaText(50_000, 0, 'bulan lalu', false).tone).toBe('neutral')
    expect(expenseDeltaText(50_000, 50_000, 'periode sebelumnya', false).text).toBe('Sama vs periode sebelumnya')
  })
})

describe('duplicate & split', () => {
  it('keeps the day of month and clamps at month end', () => {
    expect(sameDayInMonth('2026-09-15', '2026-10-11')).toBe('2026-10-15')
    expect(sameDayInMonth('2026-01-31', '2026-02-10')).toBe('2026-02-28')
    expect(sameDayInMonth('2024-01-31', '2024-02-10')).toBe('2024-02-29')
    expect(sameDayInMonth('2026-03-31', '2026-04-02')).toBe('2026-04-30')
  })
  it('splits evenly with remainder to the first part', () => {
    expect(splitEvenly(100, 3)).toEqual([34, 33, 33])
    expect(splitEvenly(1_500_000, 2)).toEqual([750_000, 750_000])
    expect(splitEvenly(1_000_001, 4)).toEqual([250_001, 250_000, 250_000, 250_000])
    expect(() => splitEvenly(10, 0)).toThrow()
  })
  it('builds one row per kos with suffixed descriptions', () => {
    const rows = splitExpenseRows(
      {
        expense_date: '2026-10-01',
        property_id: null,
        lease_id: null,
        category: 'wages',
        amount: 1_500_001,
        description: 'Gaji penjaga kos',
        vendor: 'Pak Udin',
        receipt_path: null,
      },
      ['A', 'B'],
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ property_id: 'A', amount: 750_001, description: 'Gaji penjaga kos (1/2)', vendor: 'Pak Udin' })
    expect(rows[1]).toMatchObject({ property_id: 'B', amount: 750_000, description: 'Gaji penjaga kos (2/2)' })
    expect(rows[0].amount + rows[1].amount).toBe(1_500_001)
  })
})

describe('validateExpenseForm', () => {
  const ok = {
    expense_date: '2026-10-11',
    property: SHARED_VALUE,
    category: 'utilities' as const,
    lease_id: '',
    amount: 50_000,
    description: 'Listrik',
  }
  it('accepts a valid form', () => {
    expect(validateExpenseForm(ok)).toEqual({})
  })
  it('reports Indonesian messages per field', () => {
    const errors = validateExpenseForm({ ...ok, expense_date: '', property: '', amount: 0, description: '  ' })
    expect(errors.expense_date).toBe('Tanggal wajib diisi.')
    expect(errors.property).toMatch(/Pilih kos/)
    expect(errors.amount).toBe('Jumlah harus lebih dari 0.')
    expect(errors.description).toBe('Deskripsi wajib diisi.')
    expect(validateExpenseForm({ ...ok, expense_date: '2026-02-30' }).expense_date).toBe('Tanggal tidak valid.')
  })
  it('requires a lease for refund categories', () => {
    expect(validateExpenseForm({ ...ok, category: 'deposit_refund' }).lease_id).toBe('Pilih sewa yang menerima pengembalian.')
    expect(validateExpenseForm({ ...ok, category: 'deposit_refund', lease_id: 'L1' })).toEqual({})
  })
  it('lets a chosen lease stand in for the kos on refunds (kos follows the lease)', () => {
    expect(validateExpenseForm({ ...ok, property: '', category: 'rent_refund', lease_id: 'L1' })).toEqual({})
    expect(validateExpenseForm({ ...ok, property: '', category: 'rent_refund' }).property).toMatch(/Pilih kos/)
    expect(validateExpenseForm({ ...ok, property: '', category: 'utilities', lease_id: 'L1' }).property).toMatch(/Pilih kos/)
  })
})

describe('operatingExpenseRows', () => {
  it('drops both refund categories, keeps everything else', () => {
    const rows = [
      mkExpense({ id: '1', category: 'wages', amount: 1_500_000 }),
      mkExpense({ id: '2', category: 'deposit_refund', amount: 500_000 }),
      mkExpense({ id: '3', category: 'rent_refund', amount: 300_000 }),
      mkExpense({ id: '4', category: 'supplies', amount: 50_000 }),
    ]
    expect(operatingExpenseRows(rows).map((e) => e.id)).toEqual(['1', '4'])
  })
})

describe('canEditExpenses (mirror of the admin-only expenses_update / expenses_delete policies)', () => {
  it('lets owners and admins edit and delete', () => {
    expect(canEditExpenses('owner')).toBe(true)
    expect(canEditExpenses('admin')).toBe(true)
  })
  it('never lets staff edit or delete, not even rows they recorded', () => {
    expect(canEditExpenses('staff')).toBe(false)
  })
})

describe('saveErrorMessage', () => {
  it('translates the PostgREST 0-row update failure', () => {
    expect(saveErrorMessage(new Error('JSON object requested, multiple (or no) rows returned'), 'x')).toBe(UPDATE_DENIED_MESSAGE)
    expect(saveErrorMessage(new Error('PGRST116'), 'x')).toBe(UPDATE_DENIED_MESSAGE)
    expect(saveErrorMessage(new Error('The result contains 0 rows'), 'x')).toBe(UPDATE_DENIED_MESSAGE)
  })
  it('keeps other messages and falls back for non-errors', () => {
    expect(saveErrorMessage(new Error('Anda tidak memiliki izin untuk tindakan ini.'), 'x')).toBe('Anda tidak memiliki izin untuk tindakan ini.')
    expect(saveErrorMessage('boom', 'Gagal menyimpan pengeluaran.')).toBe('Gagal menyimpan pengeluaran.')
    expect(saveErrorMessage(new Error(''), 'Gagal')).toBe('Gagal')
  })
  it('delete message is distinct from the update one', () => {
    expect(DELETE_DENIED_MESSAGE).not.toBe(UPDATE_DENIED_MESSAGE)
    expect(DELETE_DENIED_MESSAGE).toMatch(/menghapus/)
  })
})

// ---------- refund guards (a deposit refund must not be entered twice) ----------

function mkLease(partial: Partial<Lease> = {}): Lease {
  return {
    id: 'L1',
    org_id: 'org',
    property_id: 'A',
    room_id: 'R1',
    tenant_id: 'T1',
    period_type: 'monthly',
    price_per_period: 1_500_000,
    deposit_amount: 500_000,
    start_date: '2026-10-01',
    end_date: '2026-10-31',
    status: 'ended',
    checkout_date: '2026-11-01',
    notes: null,
    created_at: '',
    updated_at: '',
    ...partial,
  }
}

function mkPayment(partial: Partial<Payment> & { id: string }): Payment {
  return {
    org_id: 'org',
    property_id: 'A',
    invoice_id: null,
    lease_id: 'L1',
    amount: 500_000,
    paid_at: '2026-10-01',
    method: 'cash',
    kind: 'deposit',
    notes: null,
    created_by: null,
    created_at: '',
    updated_at: '',
    ...partial,
  } as Payment
}

describe('deposit refund guard', () => {
  const refundForm = {
    expense_date: '2026-11-10',
    property: '',
    category: 'deposit_refund' as const,
    lease_id: 'L1',
    amount: 500_000,
    description: 'Pengembalian jaminan',
  }

  it('refuses a second refund once the check-out refund is recorded (received 500.000, refunded 500.000 -> held 0)', () => {
    const lease = mkLease()
    const payments = [mkPayment({ id: 'p1', amount: 500_000 })]
    const expenses = [mkExpense({ id: 'e1', category: 'deposit_refund', lease_id: 'L1', amount: 500_000 })]
    const deposit = depositHeldForRefund(lease, payments, expenses)
    expect(deposit.held).toBe(0)
    expect(validateExpenseForm(refundForm, { deposit }).amount).toBe(
      'Melebihi jaminan yang dipegang (Rp 0). Pengembalian saat checkout sudah tercatat otomatis.',
    )
  })

  it('counts potong jaminan: deposit 1.000.000, 200.000 applied -> held 800.000; 800.000 passes, 800.001 is refused', () => {
    const lease = mkLease({ deposit_amount: 1_000_000 })
    const payments = [
      mkPayment({ id: 'p1', amount: 1_000_000 }),
      mkPayment({ id: 'p2', amount: 200_000, kind: 'other', method: 'deposit' }),
    ]
    const deposit = depositHeldForRefund(lease, payments, [])
    expect(deposit.held).toBe(800_000)
    expect(validateExpenseForm({ ...refundForm, amount: 800_000 }, { deposit })).toEqual({})
    expect(validateExpenseForm({ ...refundForm, amount: 800_001 }, { deposit }).amount).toBe(
      'Melebihi jaminan yang dipegang (Rp 800.000). Pengembalian saat checkout sudah tercatat otomatis.',
    )
    expect(depositRefundSummary(deposit)).toBe('Jaminan dipegang Rp 800.000 (diterima Rp 1.000.000, sudah dikembalikan atau dipotong Rp 200.000)')
  })

  it('leaves the edited expense out: editing a 500.000 refund down to 400.000 is allowed, up to 500.001 is not', () => {
    const lease = mkLease()
    const payments = [mkPayment({ id: 'p1', amount: 500_000 })]
    const expenses = [mkExpense({ id: 'e1', category: 'deposit_refund', lease_id: 'L1', amount: 500_000 })]
    const withSelf = depositHeldForRefund(lease, payments, expenses)
    expect(withSelf.held).toBe(0)
    const deposit = depositHeldForRefund(lease, payments, expenses, 'e1')
    expect(deposit.held).toBe(500_000)
    expect(deposit.returned).toBe(0)
    expect(validateExpenseForm({ ...refundForm, amount: 400_000 }, { deposit })).toEqual({})
    expect(validateExpenseForm({ ...refundForm, amount: 500_000 }, { deposit })).toEqual({})
    expect(validateExpenseForm({ ...refundForm, amount: 500_001 }, { deposit }).amount).toMatch(/^Melebihi jaminan/)
  })

  it('ignores other leases and other categories, and clamps a negative held in the message', () => {
    const lease = mkLease()
    const payments = [mkPayment({ id: 'p1', amount: 500_000 }), mkPayment({ id: 'p2', lease_id: 'L2', amount: 900_000 })]
    const expenses = [
      mkExpense({ id: 'e1', category: 'deposit_refund', lease_id: 'L2', amount: 900_000 }),
      mkExpense({ id: 'e2', category: 'rent_refund', lease_id: 'L1', amount: 300_000 }),
    ]
    expect(depositHeldForRefund(lease, payments, expenses).held).toBe(500_000)
    const negative = depositHeldForRefund(lease, payments, [mkExpense({ id: 'e3', category: 'deposit_refund', lease_id: 'L1', amount: 700_000 })])
    expect(negative.held).toBe(-200_000)
    expect(depositRefundError(negative, 1)).toMatch(/\(Rp 0\)/)
    // the held line and the refusal show the same number
    expect(depositRefundSummary(negative)).toMatch(/^Jaminan dipegang Rp 0 \(/)
  })

  it('save-time guard refuses when the fresh lease is missing, and otherwise applies the held amount', () => {
    expect(depositRefundGuard(refundForm, undefined, [], [])).toEqual({ lease_id: 'Sewa tidak ditemukan; muat ulang.' })
    const lease = mkLease()
    const payments = [mkPayment({ id: 'p1', amount: 500_000 })]
    const expenses = [mkExpense({ id: 'e1', category: 'deposit_refund', lease_id: 'L1', amount: 500_000 })]
    expect(depositRefundGuard({ ...refundForm, amount: 500_000 }, lease, payments, expenses).amount).toMatch(/^Melebihi jaminan/)
    expect(depositRefundGuard({ ...refundForm, amount: 400_000 }, lease, payments, expenses, 'e1')).toEqual({})
  })

  it('only applies to deposit_refund with a lease; other categories and no check pass through', () => {
    const deposit = depositHeldForRefund(mkLease(), [], [])
    expect(deposit.held).toBe(0)
    expect(validateExpenseForm({ ...refundForm, category: 'rent_refund' }, { deposit })).toEqual({})
    expect(validateExpenseForm({ ...refundForm, category: 'utilities', lease_id: '', property: SHARED_VALUE }, { deposit })).toEqual({})
    expect(validateExpenseForm(refundForm)).toEqual({})
    expect(validateExpenseForm({ ...refundForm, lease_id: '' }, { deposit }).lease_id).toBe('Pilih sewa yang menerima pengembalian.')
    expect(validateExpenseForm({ ...refundForm, amount: 0 }, { deposit }).amount).toBe('Jumlah harus lebih dari 0.')
  })
})

describe('rent refund note', () => {
  it('lists rent refunds already recorded for the lease, oldest first, without the one being edited', () => {
    const expenses = [
      mkExpense({ id: 'e2', category: 'rent_refund', lease_id: 'L1', amount: 100_000, expense_date: '2026-11-05' }),
      mkExpense({ id: 'e1', category: 'rent_refund', lease_id: 'L1', amount: 300_000, expense_date: '2026-11-03' }),
      mkExpense({ id: 'e3', category: 'rent_refund', lease_id: 'L2', amount: 999_000 }),
      mkExpense({ id: 'e4', category: 'deposit_refund', lease_id: 'L1', amount: 500_000 }),
    ]
    expect(earlierRentRefunds('L1', expenses).map((e) => e.id)).toEqual(['e1', 'e2'])
    expect(earlierRentRefunds('L1', expenses, 'e1').map((e) => e.id)).toEqual(['e2'])
    expect(rentRefundNote(earlierRentRefunds('L1', expenses, 'e2'))).toBe('Sudah ada pengembalian sewa Rp 300.000 pada 3 Nov 2026.')
    expect(rentRefundNote(earlierRentRefunds('L1', expenses))).toBe(
      'Sudah ada pengembalian sewa Rp 300.000 pada 3 Nov 2026 dan Rp 100.000 pada 5 Nov 2026.',
    )
    expect(rentRefundNote(earlierRentRefunds('L9', expenses))).toBeNull()
  })
})

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'

let state: Record<string, unknown> = {}
const calls: unknown[][] = []
vi.mock('../../hooks/useTable', () => ({
  useTable: (...args: unknown[]) => {
    calls.push(args)
    return { data: undefined, isPending: false, isError: false, ...state }
  },
}))

import { useHistoryIncome } from './useHistoryIncome'

afterEach(() => {
  cleanup()
  state = {}
  calls.length = 0
})

describe('useHistoryIncome', () => {
  it('reads history_income by paid_at ascending without retrying', () => {
    state = { data: [{ id: 'h1' }] }
    const { result } = renderHook(useHistoryIncome)
    expect(calls[0]).toEqual(['history_income', { orderBy: { column: 'paid_at', ascending: true } }, { retry: false }])
    expect(result.current).toEqual({ rows: [{ id: 'h1' }], isPending: false, failed: false })
  })

  it('is pending while it loads', () => {
    state = { isPending: true }
    expect(renderHook(useHistoryIncome).result.current).toMatchObject({ rows: [], isPending: true, failed: false })
  })

  it('a failed query (the server has no table yet) gives no rows, failed, and is not pending', () => {
    state = { isError: true, error: new Error('relation does not exist') }
    expect(renderHook(useHistoryIncome).result.current).toEqual({ rows: [], isPending: false, failed: true })
  })

  it('a failed background refresh keeps the rows it has', () => {
    state = { isError: true, data: [{ id: 'h1' }] }
    expect(renderHook(useHistoryIncome).result.current).toMatchObject({ rows: [{ id: 'h1' }], failed: false })
  })
})

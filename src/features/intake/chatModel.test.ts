import { describe, expect, it } from 'vitest'
import { composeReply, parseIntakeByRules, type IntakeCheckIn, type IntakeExpense } from '../../domain/intake'
import type { IntakeMessage, Payment } from '../../types/db'
import type { QuickCheckInSaved } from '../quick/QuickCheckInModal'
import {
  currentDraft,
  dayLabel,
  dismissedText,
  groupHistory,
  historyForParser,
  mergeMessages,
  proofMissing,
  proofReplies,
  readPayload,
  savedCheckInText,
  savedExpenseText,
  visibleHistory,
  withoutEntry,
  type ChatPayload, photoForForm, settleProof } from './chatModel'

const NOW = new Date('2026-12-29T10:00:00+07:00')
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3600_000).toISOString()

let n = 0
const message = (extra: Partial<IntakeMessage> & { payload?: ChatPayload | unknown } = {}): IntakeMessage => ({
  id: `m${++n}`,
  org_id: 'o1',
  user_id: 'u1',
  role: 'user',
  content: `pesan ${n}`,
  payload: null,
  created_at: hoursAgo(1),
  ...extra,
})

const checkin: IntakeCheckIn = {
  kind: 'checkin',
  room: 'A3',
  tenant_name: 'Tamu Contoh',
  start_date: '2026-12-28',
  period_type: 'daily',
  quantity: 7,
  rent_total: 950_000,
  paid_amount: null,
  deposit: 200_000,
  method: 'cash',
  extras: [],
}
const expense: IntakeExpense = { kind: 'expense', date: '2026-12-29', amount: 50_000, description: 'Lampu', method: null }
const assistant = (payload: ChatPayload, extra: Partial<IntakeMessage> = {}) => message({ role: 'assistant', payload, ...extra })

describe('the history shown', () => {
  it("is the member's own, at most 60 days old, the newest 200, oldest first", () => {
    const old = message({ created_at: hoursAgo(61 * 24) })
    const other = message({ user_id: 'u2' })
    const own = Array.from({ length: 205 }, () => message())
    const shown = visibleHistory([old, other, ...own], 'u1', NOW)
    expect(shown).toHaveLength(200)
    expect(shown[0]).toBe(own[5])
    expect(shown.at(-1)).toBe(own[204])
    expect(visibleHistory([old, message({ created_at: hoursAgo(59 * 24) })], 'u1', NOW)).toHaveLength(1)
  })

  it('adds the messages only this page has, without doubling the saved ones', () => {
    const a = message()
    const b = message()
    expect(mergeMessages([a], [a, b])).toEqual([a, b])
  })

  it('sends the last 12 messages along', () => {
    const all = Array.from({ length: 15 }, () => message())
    const sent = historyForParser(all)
    expect(sent).toHaveLength(12)
    expect(sent[0]).toEqual({ role: 'user', content: all[3].content })
  })
})

describe('the draft', () => {
  it('is what the newest assistant message with entries says; other messages do not change it', () => {
    const first = assistant({ entries: [checkin, expense] })
    const messages = [first, message(), assistant({})]
    expect(currentDraft(messages, NOW)).toMatchObject({ messageId: first.id, entries: [checkin, expense] })
    const after = assistant({ entries: [expense] })
    expect(currentDraft([...messages, after], NOW)).toMatchObject({ messageId: after.id, entries: [expense] })
    expect(currentDraft([...messages, assistant({ entries: [] })], NOW)).toBeNull()
  })

  it('is no longer offered after a day', () => {
    expect(currentDraft([assistant({ entries: [checkin] }, { created_at: hoursAgo(25) })], NOW)).toBeNull()
  })

  it('takes a follow-up answer into the same event', () => {
    const merged = parseIntakeByRules('transfer', { today: '2026-12-29', roomNames: ['A3'], draft: [{ ...checkin, method: null }] })
    expect(merged.entries).toEqual([{ ...checkin, method: 'transfer' }])
    expect(composeReply(merged)).toContain('A3')
  })

  it('drops one entry, the first of two that are equal', () => {
    expect(withoutEntry([expense, checkin, expense], { ...expense })).toEqual([checkin, expense])
    expect(withoutEntry([checkin], expense)).toEqual([checkin])
  })

  it('reads a stored payload carefully', () => {
    expect(readPayload(null)).toEqual({})
    expect(readPayload('x')).toEqual({})
    expect(readPayload({ entries: [checkin, { kind: 'lain' }, 3], engine: 'x', saved: { proofPath: 5 } })).toEqual({ entries: [checkin] })
  })
})

describe('the proof photo rule', () => {
  it('holds back a payment of a "Hanya input" member without a photo, and nothing else', () => {
    expect(proofMissing(checkin, { inputOnly: true, hasProof: false })).toBe(true)
    expect(proofMissing(checkin, { inputOnly: true, hasProof: true })).toBe(false)
    expect(proofMissing(checkin, { inputOnly: false, hasProof: false })).toBe(false)
    expect(proofMissing({ ...checkin, rent_total: null, deposit: null, method: null }, { inputOnly: true, hasProof: false })).toBe(false)
    expect(proofMissing(expense, { inputOnly: true, hasProof: false })).toBe(false)
  })
})

describe('what "Tersimpan" says', () => {
  const saved: QuickCheckInSaved = {
    roomName: 'A3',
    tenantName: 'Tamu Contoh',
    startDate: '2026-12-28',
    endDate: '2027-01-03',
    paidAmount: 950_000,
    method: 'cash',
    deposit: { amount: 200_000, paidNow: true },
    proofPath: 'o1/bukti/x.jpg',
    problem: null,
  }

  it('gives the saved values of a check-in, and says when it still has to be sent', () => {
    const text = savedCheckInText(saved, false)
    expect(text).toMatch(/^Tersimpan: check-in kamar A3, Tamu Contoh, 28 Des 2026 – 4 Jan 2027, dibayar Rp\s?950\.000 \(Tunai\), deposit Rp\s?200\.000\.$/)
    expect(savedCheckInText({ ...saved, paidAmount: 0, deposit: { amount: 200_000, paidNow: false } }, true)).toMatch(
      /belum dibayar, deposit Rp\s?200\.000 \(belum diterima\)\. Dikirim saat ada sinyal\.$/,
    )
  })

  it('says it plainly when only the stay was saved', () => {
    expect(savedCheckInText({ ...saved, problem: 'Gagal membuat tagihan.' }, false)).toContain('langkah berikutnya gagal: Gagal membuat tagihan.')
  })

  it('covers an expense and a dropped entry', () => {
    expect(savedExpenseText({ amount: 50_000, description: 'Lampu', expense_date: '2026-12-29' }, false)).toMatch(/^Tersimpan: pengeluaran Rp\s?50\.000, Lampu, 29 Des 2026\.$/)
    expect(dismissedText(expense)).toMatch(/^Diabaikan: pengeluaran/)
  })
})

describe('the proof result', () => {
  const saved = assistant({ saved: { proofPath: 'p/1.jpg' } })
  const payment = (proof_status: Payment['proof_status'], proof_note: string | null = null) => ({ proof_path: 'p/1.jpg', proof_status, proof_note }) as Payment

  it('is added once a payment has a verdict, and only once', () => {
    expect(proofReplies([saved], [payment('pending')])).toEqual([])
    expect(proofReplies([saved], [payment(null)])).toEqual([])
    expect(proofReplies([saved], [payment('match')])).toEqual([{ proofFor: saved.id, content: 'Bukti cocok.' }])
    expect(proofReplies([saved], [payment('mismatch', 'Jumlah di foto berbeda.')])).toEqual([{ proofFor: saved.id, content: 'Jumlah di foto berbeda. Perlu dicek pemilik.' }])
    expect(proofReplies([saved], [payment('unreadable')])[0].content).toBe('Bukti tidak terbaca. Perlu dicek pemilik.')
    expect(proofReplies([saved, assistant({ proofFor: saved.id })], [payment('match')])).toEqual([])
  })
})

describe("the owner's view", () => {
  it('groups by day and member, newest first, and leaves out what is older than 60 days', () => {
    const yesterdayA = message({ created_at: hoursAgo(24) })
    const todayB = message({ user_id: 'u2', created_at: hoursAgo(2) })
    const todayA1 = message({ created_at: hoursAgo(1) })
    const todayA2 = message({ created_at: hoursAgo(1) })
    const old = message({ created_at: hoursAgo(61 * 24) })
    const days = groupHistory([old, yesterdayA, todayB, todayA1, todayA2], NOW)
    expect(days.map((d) => d.members.map((m) => [m.userId, m.messages.map((x) => x.id)]))).toEqual([
      [
        ['u1', [todayA2.id, todayA1.id]],
        ['u2', [todayB.id]],
      ],
      [['u1', [yesterdayA.id]]],
    ])
    expect(dayLabel(days[0].day, NOW)).toBe('Hari ini')
    expect(dayLabel(days[1].day, NOW)).toBe('Kemarin')
  })
})

describe('the chat proof photo belongs to one check-in (SPEC 7.36)', () => {
  const file = new File(['x'], 'bukti.jpg', { type: 'image/jpeg' })
  const guestA: IntakeCheckIn = { ...checkin, room: 'A3', tenant_name: 'Tamu Satu' }
  const guestB: IntakeCheckIn = { ...checkin, room: 'B3', tenant_name: 'Tamu Dua' }

  it('stays with its check-in while that entry is read again with more filled in', () => {
    const later = { ...guestA, method: 'transfer' as const }
    expect(settleProof({ file, entry: { ...guestA, method: null } }, [guestA], [later])).toEqual({ file, entry: later })
  })

  it('is dropped when another guest replaces the entry, never handed to that guest', () => {
    expect(settleProof({ file, entry: guestA }, [guestA], [guestB])).toBeNull()
    expect(settleProof({ file, entry: guestA }, [guestA], [expense])).toBeNull()
    // an entry that named neither room nor guest is not "continued" by any later check-in
    const nameless: IntakeCheckIn = { ...checkin, room: null, tenant_name: null, rent_total: 450_000 }
    expect(settleProof({ file, entry: nameless }, [nameless], [guestB])).toBeNull()
  })

  it('without an entry it takes the next check-in, waits when there are several, and goes when something else comes', () => {
    const pending = { file, entry: null }
    expect(settleProof(pending, [], [guestA])).toEqual({ file, entry: guestA })
    expect(settleProof(pending, [], [])).toBe(pending)
    expect(settleProof(pending, [], [guestA, guestB])).toBe(pending)
    expect(settleProof(pending, [], [expense])).toBeNull()
    expect(settleProof(null, [], [guestA])).toBeNull()
  })

  it('opens a form only with the photo of that check-in', () => {
    const proof = { file, entry: guestA }
    expect(photoForForm(proof, guestA, 'A3')).toBe(file)
    expect(photoForForm(proof, guestB, 'B3')).toBeNull()
    // the quick button: the entry's own room only
    expect(photoForForm(proof, null, 'A3')).toBe(file)
    expect(photoForForm(proof, null, 'B3')).toBeNull()
    expect(photoForForm({ file, entry: null }, null, 'B3')).toBe(file)
    expect(photoForForm({ file, entry: null }, guestB, 'B3')).toBeNull()
  })
})

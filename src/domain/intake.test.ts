import { describe, expect, it } from 'vitest'
import { composeReply, guardPayments, hasPayment, matchRoomName, NO_CHECK_IN_WORD_WARNING, normalizeIntakeResult, OFF_TOPIC_REPLY, parseIntakeByRules, type IntakeCheckIn, type IntakeCheckOut, type IntakeEntry, type IntakeExpense } from './intake'

// Pesan bibi -> isian form. Invented names and figures only.
const ROOMS = ['A15', 'D1', 'D2', 'D08', 'B3', '101']
const read = (text: string, today = '2026-12-31', roomNames = ROOMS) => parseIntakeByRules(text, { today, roomNames })
const checkIn = (text: string, today?: string) => read(text, today).entries[0] as IntakeCheckIn
const checkOut = (text: string, today?: string) => read(text, today).entries[0] as IntakeCheckOut
const expense = (text: string, today?: string) => read(text, today).entries[0] as IntakeExpense

describe('matchRoomName', () => {
  it('takes letter and number in either order, with a leading zero or a prefix, in any case', () => {
    for (const written of ['15a', '15A', 'a15', 'A15', 'kmr 15 a', 'kamar 15a', 'A-15', 'a 015', 'Kamar no. 15A']) {
      expect(matchRoomName(written, ROOMS), written).toBe('A15')
    }
    expect(matchRoomName('1d', ROOMS)).toBe('D1')
    expect(matchRoomName('d01', ROOMS)).toBe('D1')
    expect(matchRoomName('8d', ROOMS)).toBe('D08')
    expect(matchRoomName('kmr 2d', ROOMS)).toBe('D2')
    expect(matchRoomName('kamar 101', ROOMS)).toBe('101')
    expect(matchRoomName('3', ['Kamar 3', 'Kamar 4'])).toBe('Kamar 3')
  })

  it('gives null for no match or two different names that fit', () => {
    expect(matchRoomName('9z', ROOMS)).toBeNull()
    expect(matchRoomName('', ROOMS)).toBeNull()
    expect(matchRoomName('15', ROOMS)).toBeNull()
    expect(matchRoomName('1d', ['D1', 'D01'])).toBeNull()
    // written exactly as one of them: that one
    expect(matchRoomName('D01', ['D1', 'D01'])).toBe('D01')
  })

  it('the same name in two kos is that name (the form asks which kos)', () => {
    expect(matchRoomName('1a', ['A1', 'A1'])).toBe('A1')
  })
})

describe('parseIntakeByRules: the four kinds of message bibi sends', () => {
  it('a one-night check-in over new year with an extra bed', () => {
    const out = read('Ini check in kmr 1d\nDari tgl 31-1=1hari\nKmrnye 300+extra bad 2=(100) totalnya 400 udah lunas')
    expect(out.engine).toBe('rules')
    expect(out.entries).toEqual([
      {
        kind: 'checkin',
        room: 'D1',
        tenant_name: null,
        start_date: '2026-12-31',
        period_type: 'daily',
        quantity: 1,
        rent_total: 300_000,
        paid_amount: null,
        deposit: null,
        method: null,
        extras: [{ name: 'extra bed', amount: 100_000 }],
      },
    ])
    expect(out.unclear).toEqual(['Nama penyewa tidak disebut', 'Deposit tidak disebut', 'Cara bayar tidak disebut'])
  })

  it('a week with the name on its own line, rent, deposit and cash', () => {
    const out = read('check in kamar 2d\nimran\ntanggal 28 des sampai tanggal 4 (7 hari)\nbayar 950 rb dan deposit 200rb. bayar cash tunai')
    expect(out.entries).toEqual([
      {
        kind: 'checkin',
        room: 'D2',
        tenant_name: 'Imran',
        start_date: '2026-12-28',
        period_type: 'daily',
        quantity: 7,
        rent_total: 950_000,
        paid_amount: null,
        deposit: 200_000,
        method: 'cash',
        extras: [],
      },
    ])
    expect(out.unclear).toEqual([])
  })

  it('a check-out with the deposit returned', () => {
    const out = read('hari ini 15a sudah checkout, deposit sudah dikembalikan')
    expect(out.entries).toEqual([{ kind: 'checkout', room: 'A15', tenant_name: null, date: '2026-12-31', deposit_returned: true }])
    expect(out.unclear).toEqual(['Nama penyewa tidak disebut'])
  })

  it('a check-in without a room number: "kamar 1 hari" is not room 1', () => {
    const out = read('ini masuk kamar 1 hari\n23 sampai 24  bayar 250rb')
    expect(out.entries).toEqual([
      {
        kind: 'checkin',
        room: null,
        tenant_name: null,
        start_date: '2026-12-23',
        period_type: 'daily',
        quantity: 1,
        rent_total: 250_000,
        paid_amount: null,
        deposit: null,
        method: null,
        extras: [],
      },
    ])
    expect(out.unclear).toContain('Kamar tidak disebut')
    expect(out.unclear).toContain('Cara bayar tidak disebut')
  })
})

describe('parseIntakeByRules: dates', () => {
  const start = (text: string, today: string) => checkIn(`check in kmr 1d ${text}`, today).start_date

  it('rolls over the year in both directions', () => {
    expect(start('tgl 31-1', '2026-12-31')).toBe('2026-12-31')
    expect(start('tgl 31-1', '2027-01-01')).toBe('2026-12-31')
    expect(start('tanggal 28 des sampai tanggal 4', '2027-01-02')).toBe('2026-12-28')
    expect(start('tgl 1 sampai 3', '2026-12-31')).toBe('2027-01-01')
    expect(start('tgl 2 jan', '2026-12-30')).toBe('2027-01-02')
    expect(start('tgl 30 des', '2027-01-03')).toBe('2026-12-30')
  })

  it('counts the nights of a range', () => {
    expect(checkIn('check in kmr 1d tgl 30 sampai 2').quantity).toBe(3)
    expect(checkIn('check in kmr 1d 28 sampai 4 jan')).toMatchObject({ start_date: '2026-12-28', quantity: 7 })
    expect(checkIn('check in kmr 1d 30/12 s/d 2/1')).toMatchObject({ start_date: '2026-12-30', quantity: 3 })
  })

  it('reads "17-12" as 17 December and a written year as it stands', () => {
    expect(checkIn('check in kmr 1d tgl 17-12', '2026-12-18')).toMatchObject({ start_date: '2026-12-17', quantity: null })
    expect(start('tgl 31-12-2026', '2027-01-04')).toBe('2026-12-31')
  })

  it('says when the dates and the number of days disagree', () => {
    const out = read('check in kmr 1d tgl 28 sampai 30, 7 hari')
    expect(out.unclear.some((u) => u.includes('tidak cocok'))).toBe(true)
  })

  it('kemarin and besok', () => {
    expect(checkOut('15a checkout kemarin', '2027-01-01').date).toBe('2026-12-31')
    expect(checkOut('15a checkout besok').date).toBe('2027-01-01')
    expect(checkOut('15a checkout').date).toBeNull()
    expect(checkOut('15a sudah keluar tadi').date).toBe('2026-12-31')
    expect(checkOut('15a sudah keluar tadi malam').date).toBeNull()
  })
})

describe('parseIntakeByRules: money, method, period', () => {
  const rent = (text: string) => checkIn(`check in kmr 1d ${text}`).rent_total

  it('rb, ribu, k, jt, dotted thousands and bare numbers', () => {
    expect(rent('bayar 250rb')).toBe(250_000)
    expect(rent('bayar 250 ribu')).toBe(250_000)
    expect(rent('bayar 250k')).toBe(250_000)
    expect(rent('bayar 1,5jt')).toBe(1_500_000)
    expect(rent('bayar 2 juta')).toBe(2_000_000)
    expect(rent('bayar Rp 1.250.000')).toBe(1_250_000)
    expect(rent('bayar 300')).toBe(300_000)
    expect(rent('bayar 350000')).toBe(350_000)
    expect(rent('sebulan 1jt')).toBe(1_000_000)
  })

  it('takes the rent out of a total only when no deposit can be inside it', () => {
    expect(rent('totalnya 400 + extra bed 100')).toBe(300_000)
    const out = read('check in kmr 1d totalnya 600 deposit 200')
    expect(out.entries[0]).toMatchObject({ rent_total: null, deposit: 200_000 })
    expect(out.unclear.some((u) => u.includes('deposit'))).toBe(true)
  })

  it('flags a down payment or a shortfall, so a part payment is not taken for the rent unnoticed', () => {
    for (const text of ['bayar 500rb kurang 200rb', 'dp 100rb total 300rb']) {
      expect(read(`check in kmr 1d ${text}`).unclear.some((u) => u.includes('DP atau kekurangan')), text).toBe(true)
    }
  })

  it('method and period words', () => {
    expect(checkIn('check in 1d bayar 1jt tf, 1 bulan')).toMatchObject({ method: 'transfer', period_type: 'monthly', quantity: 1, rent_total: 1_000_000 })
    expect(checkIn('check in 1d 2 minggu cash')).toMatchObject({ method: 'cash', period_type: 'weekly', quantity: 2 })
    expect(checkIn('check in 1d cash atau transfer').method).toBeNull()
  })

  it('a deposit that was not returned', () => {
    expect(checkOut('15a check out, deposit belum dikembalikan').deposit_returned).toBe(false)
    expect(checkOut('15a check out, deposit hangus').deposit_returned).toBe(false)
    expect(checkOut('15a check out').deposit_returned).toBeNull()
  })

  it('a name after "atas nama"', () => {
    expect(checkIn('check in kmr 1d atas nama pak budi santoso bayar 200rb').tenant_name).toBe('Budi Santoso')
  })
})

describe('parseIntakeByRules: rooms and several events', () => {
  it('names a room that is not on the list instead of guessing', () => {
    const out = read('check in kamar 9z bayar 200rb')
    expect(out.entries[0]).toMatchObject({ room: null })
    expect(out.unclear).toContain('Kamar "9z" tidak cocok dengan daftar kamar')
  })

  it('gives no entry for two rooms or a check-in and check-out in one sentence', () => {
    expect(read('15a dan 1d sudah checkout').entries).toEqual([])
    const out = read('15a checkout, check in 1d')
    expect(out.entries).toEqual([])
    expect(out.unclear[0]).toMatch(/satu kejadian/)
  })

  it('reads separate paragraphs as separate events', () => {
    const out = read('15a sudah checkout hari ini\n\ncheck in kmr 1d bayar 200rb')
    expect(out.entries.map((e) => [e.kind, 'room' in e ? e.room : null])).toEqual([
      ['checkout', 'A15'],
      ['checkin', 'D1'],
    ])
  })
})

describe('parseIntakeByRules: expenses', () => {
  it('a purchase with a sum', () => {
    expect(expense('hari ini beli lampu 2 buah 50rb cash')).toEqual({ kind: 'expense', date: '2026-12-31', amount: 50_000, description: 'Beli lampu 2 buah', method: 'cash' })
    expect(expense('bayar listrik 500.000')).toMatchObject({ amount: 500_000, date: null })
  })

  it('two sums are left for the person', () => {
    const out = read('beli sabun 20rb dan lampu 30rb')
    expect(out.entries[0]).toMatchObject({ amount: null })
  })
})

describe('parseIntakeByRules: nothing recognised', () => {
  it.each(['', '   ', 'halo bu apa kabar', 'ok siap', '12345', '🙂🙂', 'token listrik habis', 'x'.repeat(10_000)])('%j gives no entry and says so', (text) => {
    const out = read(text)
    expect(out.entries).toEqual([])
    expect(out.unclear.length).toBeGreaterThan(0)
  })

  it('long runs of blanks do not stall the patterns', () => {
    const started = performance.now()
    expect(checkIn(`check in kmr 1d extra bed${' '.repeat(3_000)}100`).extras).toEqual([{ name: 'extra bed', amount: 100_000 }])
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('a broken today gives no entry rather than a wrong date', () => {
    expect(read('check in 1d', 'kapan').entries).toEqual([])
  })
})

describe('normalizeIntakeResult', () => {
  const clean = (raw: unknown) => normalizeIntakeResult(raw, { roomNames: ROOMS })
  const good = { kind: 'checkin', room: '1d', tenant_name: ' Budi  ', start_date: '2026-12-31', period_type: 'daily', quantity: 1, rent_total: 300000, paid_amount: null, deposit: 0, method: 'cash', extras: [] }

  it.each([null, undefined, 'hai', 42, [], {}, { entries: 'x', unclear: 5, notes: {} }])('%j gives an empty result', (raw) => {
    expect(clean(raw)).toEqual({ entries: [], unclear: [], notes: '', reply: '' })
  })

  it('keeps a good entry, with the room by its name in the list', () => {
    expect(clean({ entries: [good], unclear: ['Cek nama'], notes: 'n' })).toEqual({ entries: [{ ...good, room: 'D1', tenant_name: 'Budi' }], unclear: ['Cek nama'], notes: 'n', reply: '' })
  })

  it('drops malformed entries and says so', () => {
    const out = clean({ entries: [null, 5, [], { kind: 'delete_all' }, good] })
    expect(out.entries).toHaveLength(1)
    expect(out.unclear[0]).toMatch(/tidak dapat dibaca/)
  })

  it('takes a rent of 0 and an absurd sum as not stated', () => {
    const entry = (over: object) => clean({ entries: [{ kind: 'checkin', ...over }] }).entries[0]
    expect(entry({ rent_total: 0 })).toMatchObject({ rent_total: null })
    expect(entry({ rent_total: 1_000_000_001, deposit: 2e12 })).toMatchObject({ rent_total: null, deposit: null })
    // an absurd payment is no payment: null would mean paid in full
    expect(entry({ rent_total: 500_000, paid_amount: 2e12 })).toMatchObject({ paid_amount: 0 })
    expect(entry({ rent_total: 1_000_000_000 })).toMatchObject({ rent_total: 1_000_000_000 })
  })

  it('clamps amounts, refuses impossible values and unknown rooms', () => {
    const out = clean({
      entries: [
        {
          kind: 'checkin',
          room: '99z',
          tenant_name: 7,
          start_date: '2026-02-30',
          period_type: 'yearly',
          quantity: -2,
          rent_total: -5,
          deposit: 1e30,
          method: 'bitcoin',
          extras: [{ name: 'extra bed', amount: 1.6 }, { name: '', amount: 5 }, { name: 'x', amount: 'banyak' }, null],
        },
        { kind: 'expense', date: '31/12/2026', amount: Number.NaN, description: 'a'.repeat(500), method: null },
        { kind: 'checkout', room: null, date: '2026-12-31', deposit_returned: 'yes' },
      ],
    })
    expect(out.entries[0]).toEqual({
      kind: 'checkin',
      room: null,
      tenant_name: null,
      start_date: null,
      period_type: null,
      quantity: null,
      rent_total: null,
      paid_amount: null,
      deposit: null,
      method: null,
      extras: [{ name: 'extra bed', amount: 2 }],
    })
    expect(out.entries[1]).toMatchObject({ date: null, amount: null })
    expect((out.entries[1] as IntakeExpense).description).toHaveLength(200)
    expect(out.entries[2]).toMatchObject({ deposit_returned: null, tenant_name: null })
    expect(out.unclear).toContain('Kamar "99z" tidak cocok dengan daftar kamar')
  })

  it('caps the entries at 5', () => {
    expect(clean({ entries: Array.from({ length: 50 }, () => good) }).entries).toHaveLength(5)
  })
})

describe('normalizeIntakeResult: the chat answer', () => {
  const reply = (v: unknown) => normalizeIntakeResult({ entries: [], reply: v }, { roomNames: ROOMS }).reply

  it('passes it through, keeping line breaks, at most 600 characters', () => {
    expect(reply('  Terbaca:  check-in.\n\n Tunai atau transfer? ')).toBe('Terbaca: check-in.\nTunai atau transfer?')
    expect(reply('a'.repeat(900))).toHaveLength(600)
    expect(reply(7)).toBe('')
    expect(reply(undefined)).toBe('')
  })
})

describe('an amount followed by "hari ini" is money', () => {
  it('in an expense and in a check-in', () => {
    expect(expense('beli sabun 25rb hari ini cash')).toMatchObject({ amount: 25_000, date: '2026-12-31', method: 'cash', description: 'Beli sabun' })
    expect(expense('beli galon, total 250 hari ini')).toMatchObject({ amount: 250_000 })
    expect(checkIn('check in kmr 1d, bayar 250rb hari ini')).toMatchObject({ rent_total: 250_000, start_date: '2026-12-31' })
    expect(checkIn('check in kmr 1d, bayar 250 hari ini')).toMatchObject({ rent_total: 250_000 })
  })

  it('a length stays a length', () => {
    expect(checkIn('check in kmr 1d 1 hari ini bayar 250rb')).toMatchObject({ rent_total: 250_000, quantity: null })
    expect(checkIn('check in kmr 1d bayar 2 hari')).toMatchObject({ rent_total: null, quantity: 2 })
    expect(checkIn('check in kmr 1d sewa 7 hari ini')).toMatchObject({ rent_total: null })
    expect(expense('beli sabun 250 hari')).toBeUndefined()
  })
})

describe('parseIntakeByRules: follow-ups in the chat', () => {
  const draftIn: IntakeCheckIn = {
    kind: 'checkin',
    room: null,
    tenant_name: 'Sari',
    start_date: '2026-12-31',
    period_type: 'daily',
    quantity: 1,
    rent_total: null,
    paid_amount: null,
    deposit: null,
    method: null,
    extras: [],
  }
  const follow = (text: string, draft: IntakeEntry[]) => parseIntakeByRules(text, { today: '2026-12-31', roomNames: ROOMS, draft })

  it.each([
    ['tunai', { method: 'cash' }],
    ['transfer bu', { method: 'transfer' }],
    ['kamar 2d', { room: 'D2' }],
    ['15a', { room: 'A15' }],
    ['101', { room: '101' }],
    ['250rb', { rent_total: 250_000 }],
    ['bayar 250rb hari ini', { rent_total: 250_000 }],
    ['Rp 250.000', { rent_total: 250_000 }],
    ['300', { rent_total: 300_000 }],
    ['deposit 200rb', { deposit: 200_000 }],
    ['sudah bayar 250rb cash', { rent_total: 250_000, method: 'cash' }],
  ])('%s is filled into the draft', (text, change) => {
    const out = follow(text, [draftIn])
    expect(out.entries).toEqual([{ ...draftIn, ...change }])
    expect(out.reply).toContain('Terbaca: check-in')
    // the draft given in is left as it was
    expect(draftIn.method).toBeNull()
  })

  it('never replaces a sum already written, but corrects a room or a method', () => {
    const full: IntakeCheckIn = { ...draftIn, room: 'D1', rent_total: 250_000, method: 'cash' }
    const out = follow('300rb', [full])
    expect(out.entries).toEqual([full])
    expect(out.unclear[0]).toMatch(/Jumlah uang belum dipasang/)
    expect(follow('transfer', [full]).entries).toEqual([{ ...full, method: 'transfer' }])
    expect(follow('kamar 2d', [full]).entries).toEqual([{ ...full, room: 'D2' }])
  })

  it('a bare small number is not a sum', () => {
    expect(follow('3', [draftIn]).entries).toEqual([draftIn])
  })

  it('anything else leaves the draft and says it could not be read', () => {
    for (const text of ['halo bu', 'kamar 9z']) {
      const out = follow(text, [draftIn])
      expect(out.entries, text).toEqual([draftIn])
      expect(out.reply, text).toContain(OFF_TOPIC_REPLY)
    }
  })

  it('a payment put off leaves nothing recorded as paid', () => {
    for (const text of ['tunai tapi besok saja', 'jangan lupa transfer ya nanti']) {
      expect(follow(text, [draftIn]).entries[0], text).toMatchObject({ paid_amount: 0 })
    }
  })

  it('a new event is added to the draft, the same event again replaces it', () => {
    const first: IntakeCheckIn = { ...draftIn, room: 'D1' }
    const added = follow('beli sabun 25rb hari ini cash', [first])
    expect(added.entries.map((e) => e.kind)).toEqual(['checkin', 'expense'])
    const again = follow('check in kmr 1d bayar 250rb tf', [first])
    expect(again.entries).toHaveLength(1)
    expect(again.entries[0]).toMatchObject({ room: 'D1', rent_total: 250_000, method: 'transfer' })
    const full = Array.from({ length: 5 }, () => first)
    expect(follow('beli sabun 25rb', full).entries).toHaveLength(5)
    expect(follow('beli sabun 25rb', full).unclear.join(' ')).toMatch(/Simpan dulu/)
  })
})

describe('composeReply', () => {
  const PROOF = /foto bukti bayar/

  it('says what was read, asks one question and asks for the proof of a payment', () => {
    const out = read('check in kamar 2d\nimran\ntanggal 28 des sampai tanggal 4 (7 hari)\nbayar 950 rb dan deposit 200rb')
    expect(out.reply).toBe(composeReply(out))
    expect(out.reply).toContain('Terbaca: check-in kamar D2, Imran, masuk 28 Des, 7 malam, sewa Rp 950.000, deposit Rp 200.000.')
    expect(out.reply).toContain('Bayarnya tunai atau transfer?')
    expect(out.reply).toMatch(PROOF)
    expect(out.reply.match(/\?/g)).toHaveLength(1)
  })

  it('asks in order: room, dates, amount, method', () => {
    expect(read('check in bayar 250rb').reply).toContain('Kamar berapa yang check-in?')
    expect(read('check in kmr 1d').reply).toContain('Tanggal berapa masuknya?')
    expect(read('check in kmr 1d hari ini').reply).toContain('Menginap berapa lama?')
    expect(read('check in kmr 1d hari ini 2 malam').reply).toContain('Berapa harga sewanya?')
    expect(read('check out kamar 2d').reply).toContain('Tanggal berapa keluarnya?')
  })

  it('asks for no proof when nothing is paid to the kos', () => {
    expect(read('beli sabun 25rb hari ini').reply).not.toMatch(PROOF)
    expect(read('beli sabun 25rb hari ini').reply).toContain('Periksa isiannya')
    expect(read('15a sudah checkout hari ini').reply).not.toMatch(PROOF)
  })

  it('answers something else with what it is for, and keeps within 600 characters', () => {
    expect(read('halo bu apa kabar').reply).toBe(OFF_TOPIC_REPLY)
    expect(read('token listrik habis').reply).toMatch(/tanpa jumlah uang/)
    const long: IntakeExpense = { kind: 'expense', date: null, amount: 1000, description: 'x'.repeat(200), method: null }
    const reply = composeReply({ entries: [long, long, long, long, long], unclear: [] })
    expect(reply.length).toBeLessThanOrEqual(600)
    expect(reply).toContain('Tanggal berapa pengeluarannya?')
  })
})

describe('parseIntakeByRules: what was paid, the deposit and prices per night (SPEC 7.36)', () => {
  const stay = 'check in kamar 2d imran 3 hari '
  const read = (words: string) => parseIntakeByRules(stay + words, { today: '2026-12-31', roomNames: ['D2'] })
  const checkIn = (words: string) => read(words).entries[0] as IntakeCheckIn
  const money = (words: string) => {
    const e = checkIn(words)
    return { rent: e.rent_total, paid: e.paid_amount, deposit: e.deposit, depositUnpaid: e.deposit_unpaid === true }
  }
  const m = (rent: number | null, paid: number | null, deposit: number | null, depositUnpaid = false) => ({ rent, paid, deposit, depositUnpaid })

  it.each([
    // partly paid or unpaid
    ['bayar 500rb kurang 200rb cash', m(700_000, 500_000, null)],
    ['dp 100rb cash', m(null, 100_000, null)],
    ['sewa 450rb belum bayar', m(450_000, 0, null)],
    ['bayar 450rb besok', m(450_000, 0, null)],
    ['besok baru bayar 450rb', m(450_000, 0, null)],
    ['sewa 700rb bayar 500rb', m(700_000, 500_000, null)],
    ['total 700rb bayar 500rb', m(700_000, 500_000, null)],
    ['sewa 700rb sisa 200rb', m(700_000, 500_000, null)],
    ['sewa 700rb tf 500rb', m(700_000, 500_000, null)],
    ['500rb cash kurang 200rb', m(700_000, 500_000, null)],
    ['bayar 200rb dari 500rb', m(500_000, 200_000, null)],
    ['bayar 500rb kurangnya besok', m(null, 500_000, null)],
    ['bayar 500rb dulu', m(null, 500_000, null)],
    ['belum lunas', m(null, 0, null)],
    ['sewa 700rb dp 700rb', m(700_000, 0, null)],
    // paid in full
    ['sewa 450rb tf 450rb', m(450_000, null, null)],
    ['bayar 700rb sisa 0', m(700_000, null, null)],
    ['sewa 450rb hari ini cash', m(450_000, null, null)],
    // the deposit is not the rent
    ['sewa 950rb deposit tidak ada cash', m(950_000, null, 0)],
    ['bayar 450rb deposit belum', m(450_000, null, null)],
    ['bayar 450rb deposit nggak ada', m(450_000, null, 0)],
    ['bayar 450rb tanpa deposit', m(450_000, null, 0)],
    ['bayar 450rb, deposit belum dibayar 200rb', m(450_000, null, 200_000, true)],
    ['bayar 450rb dan deposit 200rb belum', m(450_000, null, 200_000, true)],
    ['sewa 450rb dp 100rb deposit 200rb', m(450_000, 100_000, 200_000, true)],
    // the deposit is recorded only together with a rent paid in full
    ['deposit 200rb sudah dibayar, sewa belum', m(null, 0, 200_000, true)],
    ['bayar 450rb cash 200rb deposit', m(450_000, null, 200_000)],
    // rent and deposit in one sum
    ['bayar 1150rb termasuk deposit 200rb cash', m(950_000, null, 200_000)],
    ['bayar 1150rb sudah sama deposit 200rb', m(950_000, null, 200_000)],
    ['bayar 1150rb sudah termasuk deposit 200rb', m(950_000, null, 200_000)],
    ['bayar 1150rb incl deposit 200rb', m(950_000, null, 200_000)],
    ['total 1150rb termasuk deposit 200rb', m(950_000, 0, 200_000, true)],
    ['bayar 950rb belum termasuk deposit 200rb', m(950_000, null, 200_000, true)],
    // per night and compound sums
    ['harga 150rb/malam cash', m(450_000, null, null)],
    // a price alone does not say the money has come
    ['harga 150rb per malam', m(450_000, 0, null)],
    ['harga 150rb semalam', m(450_000, 0, null)],
    ['harga 150rb/hari', m(450_000, 0, null)],
    ['harga 150rb per hari', m(450_000, 0, null)],
    ['3 x 150rb', m(450_000, 0, null)],
    ['150rb x 3', m(450_000, 0, null)],
    ['bayar 1jt 200rb', m(1_200_000, null, null)],
  ])('%s', (words, expected) => {
    expect(money(words)).toEqual(expected)
  })

  it.each([
    ['bayar 500rb bayar 200rb', m(null, 0, null), 'lebih dari satu jumlah yang dibayar'],
    ['sewa 450rb harga 500rb', m(null, 0, null), 'lebih dari satu jumlah harga sewa'],
    ['bayar 450rb deposit belum', m(450_000, null, null), 'Deposit disebut belum diterima'],
    ['bayar 200rb deposit', m(null, 0, null), 'tidak jelas sewa atau deposit'],
    ['bayar 500rb deposit kurang 100rb', m(null, 0, null), 'kurang atau baru sebagian'],
    ['bayar 950rb sama deposit 200rb', m(null, 0, 200_000, true), 'Tidak jelas apakah jumlahnya sudah termasuk deposit'],
    ['sudah bayar 700rb termasuk deposit', m(null, 0, null), 'jumlah depositnya tidak cocok atau tidak disebut'],
    ['1jt 200 cash', m(null, 0, null), 'tidak jelas'],
    ['450rb 200rb', m(null, 0, null), 'tidak jelas untuk apa'],
    ['kurang lebih 500rb', m(null, 0, null), 'perkiraan'],
    ['dp 50%', m(null, 0, null), 'jumlah yang sudah diterima tidak jelas'],
    ['sewa 700rb dp 100rb sisa 500rb', m(700_000, 100_000, null), 'tidak cocok'],
  ])('%s is left open with a warning on the card and in the entry', (words, expected, line) => {
    expect(money(words)).toEqual(expected)
    expect(checkIn(words).warnings?.join(' ')).toContain(line)
    expect(read(words).unclear.join(' ')).toContain(line)
  })

  it('a price per night without a number of nights is not turned into the rent', () => {
    const out = parseIntakeByRules('check in kamar 2d imran harga 150rb/malam', { today: '2026-12-31', roomNames: ['D2'] })
    expect(out.entries[0]).toMatchObject({ period_type: 'daily', quantity: null, rent_total: null, paid_amount: 0 })
    expect(out.unclear.join(' ')).toContain('jumlah malam tidak disebut')
  })

  it.each([
    ['tgl 28 sampai 31 harga 150rb/malam', 450_000, 0],
    ['3 malam @150rb', 450_000, 0],
    ['masuk semalam 3 hari bayar 450rb', 450_000, null],
    ['150rb semalam', 150_000, 0],
  ])('check in kamar 2d %s', (words, rent, paid) => {
    const out = parseIntakeByRules(`check in kamar 2d imran ${words}`, { today: '2026-12-31', roomNames: ['D2'] })
    expect(out.entries[0]).toMatchObject({ rent_total: rent, paid_amount: paid })
  })

  it('the chat answer says what is not recorded as paid and asks no method when nothing is', () => {
    const unpaid = read('sewa 450rb belum bayar')
    expect(unpaid.reply).toContain('sewa belum dicatat dibayar')
    expect(unpaid.reply).not.toContain('tunai atau transfer')
    expect(unpaid.unclear).not.toContain('Cara bayar tidak disebut')
    expect(hasPayment(unpaid.entries[0])).toBe(false)
    const part = read('dp 100rb')
    expect(part.reply).toContain('DP Rp 100.000')
    expect(hasPayment(part.entries[0])).toBe(true)
    expect(hasPayment(read('sewa 700rb bayar 500rb').entries[0])).toBe(true)
  })

  describe('follow-ups', () => {
    const full = () => checkIn('bayar 700rb cash')
    const follow = (text: string, draft: IntakeEntry[] = [full()]) => parseIntakeByRules(text, { today: '2026-12-31', roomNames: ['D2', 'B3'], draft })

    it.each([
      ['belum bayar', { rent_total: 700_000, paid_amount: 0 }],
      ['dp 100rb', { rent_total: 700_000, paid_amount: 100_000 }],
      ['baru bayar 300rb', { rent_total: 700_000, paid_amount: 300_000 }],
      ['kurang 200rb', { rent_total: 700_000, paid_amount: 500_000 }],
      ['bayar 300rb', { rent_total: 700_000, paid_amount: 300_000 }],
    ])('%s changes what was paid, not the rent', (text, change) => {
      const out = follow(text)
      expect(out.entries).toEqual([{ ...full(), ...change, warnings: expect.any(Array) }])
    })

    it('an unpaid deposit and no deposit at all', () => {
      const draft = [checkIn('bayar 700rb deposit 200rb cash')]
      expect(follow('deposit belum', draft).entries[0]).toMatchObject({ deposit: 200_000, deposit_unpaid: true, paid_amount: null })
      expect(follow('tanpa deposit', draft).entries[0]).toMatchObject({ deposit: 0, paid_amount: null })
    })

    it('with two guests and no room named, neither is taken as paid', () => {
      const draft = [full(), { ...full(), room: 'B3', tenant_name: 'Sari' }]
      const out = follow('belum bayar', draft)
      expect(out.entries.map((e) => (e as IntakeCheckIn).paid_amount)).toEqual([0, 0])
      expect(follow('kamar b3 belum bayar', draft).entries.map((e) => (e as IntakeCheckIn).paid_amount)).toEqual([null, 0])
    })

    it('saying the same check-in again keeps what was unpaid, also without the name, until it says lunas', () => {
      const draft = [{ ...checkIn('dp 100rb'), tenant_name: 'Imran' }]
      const out = follow('check in kamar 2d 3 hari', draft)
      expect(out.entries).toHaveLength(1)
      expect(out.entries[0]).toMatchObject({ paid_amount: 100_000 })
      expect(follow('check in kamar 2d 3 hari bayar 700rb lunas', draft).entries[0]).toMatchObject({ paid_amount: null, rent_total: 700_000 })
    })
  })

  describe('guardPayments holds a server reading to the same rule', () => {
    const server = (over: Partial<IntakeCheckIn> = {}): { entries: IntakeEntry[]; unclear: string[] } => ({
      entries: [{ ...checkIn('bayar 700rb deposit 200rb cash'), ...over }],
      unclear: [],
    })

    it('a reply without a paid amount for an unpaid message is not left as paid in full', () => {
      const out = guardPayments(server(), 'sewa 700rb dp 100rb deposit 200rb')
      expect(out.entries[0]).toMatchObject({ paid_amount: 100_000, deposit_unpaid: true })
      expect(out.unclear.join(' ')).toContain('hanya Rp 100.000')
      expect(out.unclear.join(' ')).toContain('"dp"')
    })

    it('a reply that says what was paid is kept', () => {
      const reply = server({ paid_amount: 100_000 })
      // a part payment keeps its amount; the deposit does not come with it
      expect(guardPayments(reply, 'sewa 700rb dp 100rb').entries[0]).toMatchObject({ paid_amount: 100_000, deposit_unpaid: true })
      expect(guardPayments(server(), 'sewa 700rb lunas, deposit 200rb').entries).toEqual(server().entries)
    })

    it('a corrected draft that lost the DP gets it back until a message says lunas', () => {
      const draft = [checkIn('dp 100rb')]
      expect(guardPayments(server(), 'deposit 200rb', draft).entries[0]).toMatchObject({ paid_amount: 100_000 })
      expect(guardPayments(server(), 'sudah lunas', draft).entries[0]).toMatchObject({ paid_amount: null })
    })
  })

  it('the paid amount, the unpaid deposit and the warnings survive normalizeIntakeResult', () => {
    const entry = checkIn('sewa 450rb dp 100rb deposit 200rb')
    expect(normalizeIntakeResult({ entries: [entry], unclear: [], reply: 'ok' }, { roomNames: ['D2'] }).entries).toEqual([entry])
  })
})

describe('parseIntakeByRules: "kamar 300" beside a known room is a price', () => {
  it.each(['kamar', 'kmr'])('%s 300 extra bed 100 total 400', (word) => {
    const out = read(`check in 1d 31 des 1 malam ${word} 300 extra bed 100 total 400 lunas`)
    expect(out.entries).toEqual([
      {
        kind: 'checkin',
        room: 'D1',
        tenant_name: null,
        start_date: '2026-12-31',
        period_type: 'daily',
        quantity: 1,
        rent_total: 300_000,
        paid_amount: null,
        deposit: null,
        method: null,
        extras: [{ name: 'extra bed', amount: 100_000 }],
      },
    ])
  })

  it('a room of the list, a second room, or no other room: still a room', () => {
    expect(read('check in 1d dan kamar 101 1 malam').entries).toEqual([])
    expect(read('check in kamar 1d dan kamar 305 1 malam').entries).toEqual([])
    const only = read('check in kamar 300 1 malam 250rb cash')
    expect(only.entries[0]).toMatchObject({ room: null, rent_total: 250_000 })
    expect(only.unclear).toContain('Kamar "300" tidak cocok dengan daftar kamar')
  })

  it('counts in the check of a server reading too', () => {
    const entry = { ...checkIn('check in 1d 1 malam hari ini'), rent_total: 300_000, paid_amount: null }
    delete entry.warnings
    expect(guardPayments({ entries: [entry], unclear: [] }, 'check in 1d kamar 300 1 malam extra bed 100 cash').entries).toEqual([entry])
    // the only number of the message names a room, not a price (SPEC 7.36.3): no rent, nothing received
    const [alone] = guardPayments({ entries: [entry], unclear: [] }, 'check in 1d kamar 300 1 malam cash').entries as IntakeCheckIn[]
    expect(alone).toMatchObject({ rent_total: null, paid_amount: 0 })
    expect(alone.warnings?.[0]).toBe('Disebut "kamar 300": dibaca sebagai kamar lain, bukan harga sewa.')
  })
})

describe('parseIntakeByRules: a check-in without the words "check in"', () => {
  it.each([
    ['kamar 15a 1 malam 250rb tf', { room: 'A15', quantity: 1, rent_total: 250_000, paid_amount: 0, method: 'transfer', warnings: [NO_CHECK_IN_WORD_WARNING] }],
    ['a15 3 malam 28 sampai 31 bayar 840rb', { room: 'A15', quantity: 3, start_date: '2026-12-28', rent_total: 840_000, paid_amount: 0 }],
    // 'masuk' beside the room says it: paid as written
    ['a15 masuk semalam 250rb cash', { room: 'A15', quantity: 1, rent_total: 250_000, paid_amount: null }],
    ['kamar 15a 1 malam 250rb', { room: 'A15', rent_total: 250_000, paid_amount: 0 }],
    ['kamar 15a 1 malam 250rb belum bayar', { room: 'A15', rent_total: 250_000, paid_amount: 0 }],
  ])('%s', (text, expected) => {
    expect(read(text).entries).toEqual([expect.objectContaining({ kind: 'checkin', ...expected })])
  })

  it.each([
    'kamar 15a keluar 1 malam 250rb',
    'kamar 15a 1 malam 250rb sudah pulang semua',
    // no sum, no length, a room that is not on the list
    'kamar 15a 1 malam',
    'kamar 15a 250rb tf',
    'kamar 9z 1 malam 250rb tf',
    // someone who is there already stays longer
    'kamar 15a 2 malam lagi 500rb tf',
    'kamar 15a perpanjang 2 malam 500rb tf',
  ])('not a check-in: %s', (text) => {
    expect(read(text).entries.filter((e) => e.kind === 'checkin')).toEqual([])
  })

  it('an expense stays one, and beside a draft of another room it is a new guest', () => {
    expect(read('beli lampu kamar 15a 1 malam 25rb').entries.map((e) => e.kind)).toEqual(['expense'])
    const draft = read('check in kmr 1d 1 malam hari ini bayar 200rb').entries
    const out = parseIntakeByRules('kamar 15a 1 malam 250rb belum bayar', { today: '2026-12-31', roomNames: ROOMS, draft })
    expect(out.entries).toEqual([draft[0], expect.objectContaining({ room: 'A15', rent_total: 250_000, paid_amount: 0 })])
  })
})

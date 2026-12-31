import { describe, expect, it } from 'vitest'
import { guardPayments, NOT_AFFIRMED_WARNING, PAID_NO_PRICE_WARNING, parseIntakeByRules, RENT_BY_RATE_WARNING, type IntakeCheckIn, type IntakeEntry } from './intake'
import { findPaymentDoubts, PAYMENT_DOUBT_MARKERS } from './paymentDoubts'

// SPEC 7.36, money fails safe: money is recorded as received only when the message affirms it. Invented names.

const read = (words: string, length = '3 hari') => parseIntakeByRules(`check in kamar 2d imran ${length} ${words}`, { today: '2026-12-31', roomNames: ['D2'] }).entries[0] as IntakeCheckIn

/** the invoice, the rent received and the deposit received that the pre-filled form records on a plain Save */
function money(words: string, length?: string) {
  const e = read(words, length)
  return {
    rent: e.rent_total,
    received: e.paid_amount ?? e.rent_total,
    deposit: e.deposit !== null && e.deposit > 0 && !e.deposit_unpaid ? e.deposit : 0,
    warned: (e.warnings?.length ?? 0) > 0,
  }
}
const m = (rent: number | null, received: number | null, deposit: number, warned: boolean) => ({ rent, received, deposit, warned })

describe('a payment that is not affirmed is never recorded', () => {
  it.each([
    ['950rb termasuk deposit 200rb belum bayar', m(750_000, 0, 0, true)],
    ['total 950rb termasuk deposit 200rb, baru bayar 500rb', m(750_000, 500_000, 0, true)],
    ['total 950rb termasuk deposit 200rb, bayar besok', m(750_000, 0, 0, true)],
    ['sewa 600rb, bayar minggu depan', m(600_000, 0, 0, true)],
    ['sewa 600rb nanti ditransfer', m(600_000, 0, 0, true)],
    ['sewa 600rb besok transfer', m(600_000, 0, 0, true)],
    ['sewa 600rb bayar tanggal 5', m(600_000, 0, 0, true)],
    ['sewa 600rb msh kurang', m(600_000, 0, 0, true)],
    ['sewa 600rb bayar separo', m(600_000, 0, 0, true)],
    ['sewa 600rb bayar 2x', m(600_000, 0, 0, true)],
    ['sewa 600rb baru 300', m(600_000, 300_000, 0, true)],
    ['bayar 300rb, besok lagi', m(null, 300_000, 0, true)],
  ])('%s', (words, expected) => {
    expect(money(words)).toEqual(expected)
  })

  const LATER = [
    'bayar lusa',
    'bayar hari senin',
    'nanti tf',
    'transfernya nanti',
    'nanti sore bayar',
    'besok pagi bayar',
    'besok dibayarkan',
    'bayarnya sore',
    'bayar pas keluar',
    'bayar di akhir',
    'bayar setelah gajian',
    'tunggu gajian',
    'belum ada bayar',
    'belom ada uang',
    'lom bayar',
    'belun bayar',
    'belumbayar',
    'nunggak',
    'ada tunggakan',
    'bon dulu',
    'pending',
    'dicicil',
    'angsur',
    'bayar 50%',
    'kurang dikit',
    'masih ada sisa',
    'nanti ditambah',
    'harus bayar',
    'tagihan',
    'tf gagal',
  ]

  // also beside a method word or 'lunas', which alone would affirm it
  it.each(LATER)('%s', (words) => {
    for (const written of [`sewa 600rb ${words}`, `sewa 600rb cash, ${words}`, `sewa 600rb, ${words}, lunas`]) {
      expect(money(written), written).toEqual(m(600_000, 0, 0, true))
    }
  })

  it('names the marker it found', () => {
    expect(read('sewa 600rb bayar lusa').warnings?.join(' ')).toContain('"lusa"')
    expect(read('sewa 600rb bayar setelah gajian').warnings?.join(' ')).toContain('"gajian"')
  })

  it.each([
    ['sewa 600rb', 600_000],
    ['600rb', 600_000],
    ['harga 200rb permalam', 600_000],
    ['sewa 600rb, depositnya sudah lunas', 600_000],
  ])('%s: a price without a word that it was received', (words, rent) => {
    expect(money(words)).toEqual(m(rent, 0, 0, true))
  })

  it.each([['sewa 600rb lunas'], ['sewa 600rb sudah bayar'], ['bayar 600rb'], ['sudah transfer 600rb'], ['600rb cash'], ['tunai 600rb'], ['sewa 600rb tf']])('%s is received', (words) => {
    expect(money(words)).toEqual(m(600_000, 600_000, 0, false))
  })

  it('the day a payment is promised for is not the day the guest moves in', () => {
    for (const words of ['sewa 600rb bayar besok', 'sewa 600rb bayar tanggal 5', 'bayar 300rb, besok lagi']) expect(read(words).start_date, words).toBeNull()
    expect(read('besok sewa 600rb cash').start_date).toBe('2027-01-01')
  })
})

describe('a price per night, week or month, wherever the word stands', () => {
  it.each([
    ['harga 200rb permalam cash', '3 hari', m(600_000, 600_000, 0, false)],
    ['bayar 200rb malam pertama', '3 hari', m(600_000, 200_000, 0, true)],
    ['250rb perhari', '3 hari', m(750_000, 0, 0, true)],
    ['1,5jt perbulan', '3 bulan', m(4_500_000, 0, 0, true)],
    ['tarif harian 250rb', '3 hari', m(750_000, 0, 0, true)],
    ['250rb satu malam', '3 hari', m(750_000, 0, 0, true)],
    ['semalamnya 250rb', '3 hari', m(750_000, 0, 0, true)],
    ['250rb tiap malam cash', '3 hari', m(750_000, 750_000, 0, false)],
    ['250rb setiap malam cash', '3 hari', m(750_000, 750_000, 0, false)],
    ['bayar semalam 250rb', '2 malam', m(500_000, 250_000, 0, true)],
    ['bayar 250rb semalam', '2 malam', m(500_000, 250_000, 0, true)],
    ['bayar 100rb per malam', '2 minggu', m(1_400_000, 100_000, 0, true)],
  ])('%s (%s)', (words, length, expected) => {
    expect(money(words, length)).toEqual(expected)
  })

  it('leaves the rent unset when the unit of the price cannot be converted', () => {
    expect(money('500rb perminggu cash', '10 hari')).toMatchObject({ rent: null, received: 0, warned: true })
    expect(money('1,5jt perbulan cash', '45 hari')).toMatchObject({ rent: null, received: 0, warned: true })
  })
})

describe('the deposit', () => {
  it.each([
    ['sewa 600rb lunas, deposit 200rb nyusul', '3 hari', m(600_000, 600_000, 0, true)],
    ['sewa 600rb lunas, deposit nyusul 200rb', '3 hari', m(600_000, 600_000, 0, true)],
    ['sewa 600rb cash, deposit 200rb bulan depan', '3 hari', m(600_000, 600_000, 0, true)],
    ['sewa 600rb cash, deposit 200rb tgl 5', '3 hari', m(600_000, 600_000, 0, true)],
    ['sewa 600rb deposit 200rb kurang', '3 hari', m(600_000, 0, 0, true)],
    ['sewa 600rb deposit 200rb tf 600rb', '3 hari', m(600_000, 600_000, 0, true)],
    ['sewa 2jt udah termasuk deposit 500rb, bayar 1,5jt', '1 bulan', m(1_500_000, 1_500_000, 0, true)],
    ['sewa 2,8jt deposit 1jt tf 3,8jt', '1 bulan', m(2_800_000, 2_800_000, 1_000_000, false)],
    ['bayar 950rb deposit 200rb cash', '7 hari', m(950_000, 950_000, 200_000, false)],
    ['sewa 950rb deposit tidak ada cash', '3 hari', m(950_000, 950_000, 0, false)],
    ['bayar 1150rb termasuk deposit 200rb cash', '3 hari', m(950_000, 950_000, 200_000, false)],
    ['bayar 500rb kurang 200rb cash', '3 hari', m(700_000, 500_000, 0, true)],
  ])('%s (%s)', (words, length, expected) => {
    expect(money(words, length)).toEqual(expected)
  })

  it.each([['jaminan ktp'], ['jaminan kartu'], ['ktp ditahan'], ['ktp sebagai jaminan']])('%s is an identity card, not money', (held) => {
    expect(money(`600rb ${held} cash`)).toEqual(m(600_000, 600_000, 0, false))
    expect(read(`600rb ${held} cash`).deposit).toBeNull()
    expect(read(`sewa 600rb cash, ${held}, 200rb`).deposit).toBeNull()
  })
})

describe('parts', () => {
  it('takes two ways of paying as one part payment, with the first method', () => {
    const e = read('sewa 600rb tf 300 cash 200')
    expect(e).toMatchObject({ rent_total: 600_000, paid_amount: 500_000, method: 'transfer' })
    expect(e.warnings?.join(' ')).toContain('dua cara')
  })

  it.each([['panjer 100rb'], ['d.p 100rb'], ['uang mukanya 100rb'], ['titip 100rb'], ['uang masuk 100rb'], ['dp 100rb']])('%s', (words) => {
    expect(money(`sewa 600rb ${words}`)).toEqual(m(600_000, 100_000, 0, true))
  })
})

describe('follow-ups in the chat', () => {
  const follow = (text: string, draft: IntakeEntry[]) => parseIntakeByRules(text, { today: '2026-12-31', roomNames: ['D2'], draft }).entries[0] as IntakeCheckIn

  it('"sudah lunas" and "bayar 600rb" say the money has come', () => {
    const draft = [read('sewa 600rb')]
    expect(follow('sudah lunas', draft).paid_amount).toBeNull()
    expect(follow('bayar 600rb', draft).paid_amount).toBeNull()
    expect(follow('bayar 200rb', draft).paid_amount).toBe(200_000)
    expect(follow('sudah lunas', draft).warnings).toBeUndefined()
  })

  it('"sudah lunas" does not overwrite what was said to be unpaid', () => {
    expect(follow('sudah lunas', [read('sewa 600rb belum bayar')]).paid_amount).toBe(0)
  })
})

describe('guardPayments: each check-in against its own words', () => {
  const entry = (room: string, name: string, over: Partial<IntakeCheckIn> = {}): IntakeCheckIn => ({
    kind: 'checkin',
    room,
    tenant_name: name,
    start_date: null,
    period_type: 'daily',
    quantity: 3,
    rent_total: 600_000,
    paid_amount: null,
    deposit: null,
    method: null,
    extras: [],
    ...over,
  })
  const guard = (entries: IntakeEntry[], text: string, draft: IntakeEntry[] = []) => guardPayments({ entries, unclear: [] }, text, draft).entries as IntakeCheckIn[]
  const two = [entry('A3', 'Imran'), entry('B3', 'Sari')]

  it('the doubt of one guest does not reach the other', () => {
    expect(guard(two, 'check in kamar a3\nimran\n3 hari 600rb cash\n\ncheck in kamar b3\nsari\n3 hari 600rb belum bayar').map((e) => e.paid_amount)).toEqual([null, 0])
    expect(guard(two, 'kamar a3 imran 600rb besok bayar\nkamar b3 sari 600rb tf').map((e) => e.paid_amount)).toEqual([0, null])
  })

  it('applies the doubt to every check-in when the message cannot be split', () => {
    expect(guard(two, 'imran sama sari masuk a3 dan b3, semua belum bayar').map((e) => e.paid_amount)).toEqual([0, 0])
    expect(guard([entry('X9', 'Ani'), entry('Y9', 'Edo')], 'dua tamu, 600rb bayar besok').map((e) => e.paid_amount)).toEqual([0, 0])
    expect(guard([entry('X9', 'Ani'), entry('Y9', 'Edo')], 'dua tamu, sudah lunas cash').map((e) => e.paid_amount)).toEqual([null, null])
  })

  it('an unpaid deposit with several check-ins', () => {
    const both = [entry('A3', 'Imran', { deposit: 200_000 }), entry('B3', 'Sari', { deposit: 200_000 })]
    const out = guard(both, 'kamar a3 imran 600rb deposit 200rb cash\nkamar b3 sari 600rb cash deposit 200rb nyusul')
    expect(out.map((e) => e.deposit_unpaid === true)).toEqual([false, true])
    expect(guard(both, 'imran a3, sari b3 semua cash, deposit belum').map((e) => e.deposit_unpaid === true)).toEqual([true, true])
  })

  it.each([
    ['sewa 600rb bayar lusa', 0],
    ['sewa 600rb bayar 2x', 0],
    ['sewa 600rb baru 300', 300_000],
    ['sewa 600rb dp 100rb', 100_000],
    ['sewa 600rb', 0],
    ['sewa 600rb, depositnya sudah lunas', 0],
    ['sewa 600rb cash', null],
    ['sudah bayar lunas', null],
  ])('a reading said to be paid in full: %s', (text, paid) => {
    expect(guard([entry('D2', 'Imran')], `check in kamar d2 imran 3 hari ${text}`)[0].paid_amount).toBe(paid)
  })

  it('does not take a reading with no rent and no word of payment as paid', () => {
    expect(guard([entry('D2', 'Imran', { rent_total: null })], 'check in kamar d2 imran 3 hari')[0].paid_amount).toBe(0)
  })

  it('drops a deposit that was an identity card', () => {
    const out = guard([entry('D2', 'Imran', { deposit: 600_000 })], 'check in kamar d2 imran 3 hari 600rb jaminan ktp cash')
    expect(out[0]).toMatchObject({ deposit: null, paid_amount: null })
  })

  it('keeps the part payment of the draft until a message affirms the whole rent', () => {
    const draft = [entry('D2', 'Imran', { paid_amount: 300_000 })]
    for (const paid_amount of [null, 0]) {
      expect(guard([entry('D2', 'Imran', { paid_amount })], 'transfer', draft)[0].paid_amount).toBe(300_000)
      expect(guard([entry('D2', 'Imran', { paid_amount })], 'depositnya sudah lunas', draft)[0].paid_amount).toBe(300_000)
    }
    expect(guard([entry('D2', 'Imran')], 'sudah lunas', draft)[0].paid_amount).toBeNull()
  })

  it('keeps what the draft already knew to be paid when the next message is about something else', () => {
    const draft = [entry('D2', 'Imran', { deposit: 200_000 })]
    expect(guard(draft, 'transfer', draft)).toEqual(draft)
    expect(guard(draft, 'bayar besok', draft)[0]).toMatchObject({ paid_amount: 0, deposit_unpaid: true })
  })
})

describe('the doubt markers', () => {
  it('is one list of patterns, each with a kind', () => {
    expect(PAYMENT_DOUBT_MARKERS.length).toBeGreaterThan(30)
    for (const marker of PAYMENT_DOUBT_MARKERS) expect(['later', 'short', 'unpaid', 'dp']).toContain(marker.kind)
  })

  it.each([
    'nanti',
    'besok',
    'lusa',
    'bulan depan',
    'bayar tgl 5',
    'tf tanggal 5',
    'bayar senin',
    'besok sore',
    'bayarnya malam',
    'pas keluar',
    'di akhir',
    'gajian',
    'nyusul',
    'menyusul',
    'dulu',
    'kurang',
    'sisa',
    'baru 300',
    'separo',
    'setengah',
    'sebagian',
    '50%',
    'bayar 2x',
    'bayar 3 kali',
    'cicil',
    'angsur',
    'tambah lagi',
    'belum',
    'belom',
    'lom',
    'blm',
    'belun',
    'nunggak',
    'tunggakan',
    'bon',
    'pending',
    'hutang',
    'utang',
    'dp',
    'd.p',
    'panjer',
    'uang muka',
    'titip',
    'uang masuk',
  ])('finds "%s"', (words) => {
    expect(findPaymentDoubts(words).length).toBeGreaterThan(0)
  })

  it.each(['sewa 600rb cash', 'tamu baru masuk', 'baru 3 hari', 'sisa 0', 'kurang lebih 500rb', '3 x 150rb', '2x 150rb', 'masuk tgl 28', 'bayar dari tgl 28', 'semalam 150rb', 'kamar bon-bon'.slice(0, 5)])(
    'finds nothing in "%s"',
    (words) => {
      expect(findPaymentDoubts(words)).toEqual([])
    },
  )
})

// ---- the reviewed cases, each with its exact figures ----

const ROOMS = ['A1', 'A15', 'B3', 'D1', 'D2']
const rules = (text: string, draft: IntakeEntry[] = []) => parseIntakeByRules(text, { today: '2026-12-31', roomNames: ROOMS, draft })
const ruled = (text: string, draft?: IntakeEntry[]) => rules(text, draft).entries[0] as IntakeCheckIn
/** a check-in as the server's reading brings it: nothing said about what was paid, unless given */
const reading = (over: Partial<IntakeCheckIn> = {}): IntakeCheckIn => ({
  kind: 'checkin',
  room: 'A1',
  tenant_name: null,
  start_date: '2026-12-31',
  period_type: 'daily',
  quantity: 1,
  rent_total: 250_000,
  paid_amount: null,
  deposit: null,
  method: null,
  extras: [],
  ...over,
})
const guarded = (text: string, entries: IntakeCheckIn[], draft: IntakeEntry[] = []) => guardPayments({ entries, unclear: [] }, text, draft).entries as IntakeCheckIn[]
const sums = (e: IntakeCheckIn) => ({ rent: e.rent_total, paid: e.paid_amount })
const warned = (e: IntakeCheckIn) => (e.warnings ?? []).join(' ')

describe('a check-in without a rent is never paid in full', () => {
  const none = { rent_total: null }

  it('several rooms called lunas without a price: nothing is recorded for either', () => {
    const out = guarded('check in kamar 1a dan 3b 2 malam semua sudah lunas', [reading({ ...none, quantity: 2 }), reading({ ...none, quantity: 2, room: 'B3' })])
    expect(out.map(sums)).toEqual([{ rent: null, paid: 0 }, { rent: null, paid: 0 }])
    for (const e of out) expect(e.warnings).toEqual([PAID_NO_PRICE_WARNING])
  })

  it('one total for two rooms is named, not placed', () => {
    const text = 'check in kamar 1a dan 3b semua lunas total 550rb'
    for (const over of [none, { ...none, paid_amount: 550_000 }, { rent_total: 550_000 }]) {
      const out = guarded(text, [reading(over), reading({ ...over, room: 'B3' })])
      expect(out.map((e) => e.paid_amount)).toEqual([0, 0])
      for (const e of out) expect(warned(e)).toContain('550.000')
    }
  })

  it('the only sum, tied to "bayar", is the rent on both paths', () => {
    const text = 'check in kamar 1a 3 malam bayar 500rb cash'
    expect(sums(ruled(text))).toEqual({ rent: 500_000, paid: null })
    expect(sums(guarded(text, [reading({ ...none, quantity: 3 })])[0])).toEqual({ rent: 500_000, paid: null })
  })

  it('a paid sum beside another one is a part payment, and the bill follows the room rate', () => {
    const [e] = guarded('check in kamar 1a 3 malam bayar 500rb deposit 100rb cash', [reading({ ...none, quantity: 3, deposit: 100_000 })])
    expect(e).toMatchObject({ rent_total: null, paid_amount: 500_000, deposit_unpaid: true })
    expect(e.warnings).toContain(RENT_BY_RATE_WARNING)
    const dp = 'check in kamar 1a 3 malam dp 100rb'
    for (const read of [ruled(dp), guarded(dp, [reading({ ...none, quantity: 3 })])[0]]) {
      expect(sums(read)).toEqual({ rent: null, paid: 100_000 })
      expect(read.warnings).toContain(RENT_BY_RATE_WARNING)
    }
  })

  it('lunas without any sum, and a draft that had neither figure', () => {
    for (const e of [ruled('check in kamar 1a 3 malam lunas'), guarded('check in kamar 1a 3 malam lunas', [reading(none)])[0]]) {
      expect(sums(e)).toEqual({ rent: null, paid: 0 })
      expect(e.warnings).toEqual([PAID_NO_PRICE_WARNING])
    }
    expect(sums(guarded('kamar 1a', [reading(none)], [reading(none)])[0])).toEqual({ rent: null, paid: 0 })
  })
})

describe('the days of the stay are not the day of a payment', () => {
  it.each([
    ['masuk kamar a15 2 malam hari ini dan besok bayar 500rb transfer', { room: 'A15', rent_total: 500_000, start_date: '2026-12-31', quantity: 2 }],
    ['check in kamar 1a budi 1 malam sampai besok bayar 250rb cash', { room: 'A1', rent_total: 250_000, start_date: '2026-12-31', quantity: 1 }],
    ['check in kamar 1a bayar 840rb cash tgl 28 sampai 31', { room: 'A1', rent_total: 840_000, start_date: '2026-12-28', quantity: 3 }],
    ['check in kamar 1a bayar 840rb cash tgl 28-31', { room: 'A1', rent_total: 840_000, start_date: '2026-12-28', quantity: 3 }],
    ['check in kamar 1a 2 malam sudah bayar 500rb cash sampai hari jumat', { room: 'A1', rent_total: 500_000, quantity: 2 }],
    ['check in kamar 1a 1 malam bayar 250rb cash masuk besok', { rent_total: 250_000, start_date: '2027-01-01' }],
    ['check in kamar 1a 1 malam bayar 250rb cash keluar tgl 31', { rent_total: 250_000, start_date: '2026-12-30' }],
    ['check in kamar 1a 1 malam bayar 250rb cash nanti keluar tgl 31', { rent_total: 250_000, start_date: '2026-12-30' }],
  ])('%s', (text, expected) => {
    const e = ruled(text)
    expect(e).toMatchObject({ ...expected, paid_amount: null })
    expect(e.warnings).toBeUndefined()
    const [ai] = guarded(text, [reading({ ...expected, tenant_name: null })])
    expect(sums(ai)).toEqual({ rent: expected.rent_total, paid: null })
    expect(ai.warnings).toBeUndefined()
  })

  it.each([
    'bayar besok',
    'besok bayar',
    'besok transfer',
    'besok tf',
    'tf tgl 5',
    'bayar tanggal 5',
    'bayar tgl 5-1',
    'bayar tgl 5 sampai 10',
    'bayar hari senin',
    'bayar minggu depan',
    'bayar sampai besok',
    'bayar nanti keluar tgl 31',
    '2 malam dan besok tf',
    'uang masuk besok',
    'tf masuk besok',
    'cash nanti keluar',
  ])('still unpaid: %s', (words) => {
    const text = `check in kamar 1a 2 malam sewa 500rb ${words}`
    expect(sums(ruled(text))).toEqual({ rent: 500_000, paid: 0 })
    expect(ruled(text).warnings?.length).toBeGreaterThan(0)
    expect(sums(guarded(text, [reading({ rent_total: 500_000, quantity: 2 })])[0])).toEqual({ rent: 500_000, paid: 0 })
  })
})

describe('a bare rent beside a deposit that make up the stated total', () => {
  it.each([
    ['3 malam 450rb deposit 100rb total 550rb lunas tf', 450_000],
    ['3 malam 450rb deposit 100rb tf 550rb', 450_000],
    ['3 malam 450rb deposit 100rb bayar 550rb cash', 450_000],
    ['1 malam 250rb+deposit 100rb total 350rb tf', 250_000],
  ])('%s: both received', (words, rent) => {
    const text = `check in kamar 1a ${words}`
    for (const e of [ruled(text), guarded(text, [reading({ rent_total: rent, deposit: 100_000 })])[0]]) {
      expect(e).toMatchObject({ rent_total: rent, paid_amount: null, deposit: 100_000 })
      expect(e.deposit_unpaid).toBeUndefined()
      expect(e.warnings).toBeUndefined()
    }
  })

  it.each([
    // one thousand off is not the total
    ['450rb deposit 100rb total 551rb lunas tf', { rent_total: null, paid_amount: 0, deposit_unpaid: true }],
    ['450rb deposit 100rb tf 500rb', { rent_total: null, paid_amount: 0, deposit_unpaid: true }],
    // the sums agree, and nothing says they were received
    ['450rb deposit 100rb total 550rb', { rent_total: 450_000, paid_amount: 0, deposit_unpaid: true }],
    ['450rb deposit 100rb total 550rb belum bayar', { rent_total: 450_000, paid_amount: 0, deposit_unpaid: true }],
  ])('%s: nothing received', (words, expected) => {
    const e = ruled(`check in kamar 1a 3 malam ${words}`)
    expect(e).toMatchObject({ ...expected, deposit: 100_000 })
    expect(e.warnings?.length).toBeGreaterThan(0)
  })
})

describe('the price that answers the question about it', () => {
  const START = 'check in kamar 1a budi 1 malam hari ini'
  const draft = (words = '') => rules(`${START} ${words}`.trim()).entries

  it('"250rb lunas" and "250rb cash" fill a draft without a price as paid; "250rb" alone does not', () => {
    for (const text of ['250rb lunas', '250rb cash']) {
      const e = ruled(text, draft())
      expect(sums(e), text).toEqual({ rent: 250_000, paid: null })
      expect(e.warnings, text).toBeUndefined()
    }
    expect(sums(ruled('250rb', draft()))).toEqual({ rent: 250_000, paid: 0 })
    expect(ruled('250rb', draft()).warnings).toEqual([NOT_AFFIRMED_WARNING])
  })

  it('"250rb" completes a draft that said lunas, and the line about the price goes', () => {
    const said = draft('lunas')
    expect((said[0] as IntakeCheckIn).warnings).toEqual([PAID_NO_PRICE_WARNING])
    const out = rules('250rb', said)
    expect(sums(out.entries[0] as IntakeCheckIn)).toEqual({ rent: 250_000, paid: null })
    expect(out.unclear.join(' ')).not.toContain('harga sewanya tidak disebut')
    // the server may hand the draft's 0 back with its own line
    const line = 'Disebut belum dibayar atau jumlahnya belum jelas: tidak ada pembayaran sewa yang disimpan. Catat di halaman sewa sesudah check-in.'
    for (const over of [{}, { paid_amount: 0, warnings: [line] }]) {
      const ai = guardPayments({ entries: [reading(over)], unclear: over.warnings ?? [] }, '250rb', said)
      expect(sums(ai.entries[0] as IntakeCheckIn)).toEqual({ rent: 250_000, paid: null })
      expect((ai.entries[0] as IntakeCheckIn).warnings).toBeUndefined()
      expect(ai.unclear).toEqual([])
    }
  })

  it('what was said to be unpaid stays so, until the message says lunas', () => {
    for (const [words, paid] of [['belum bayar', 0], ['dp 100rb', 100_000], ['lunas, bayar besok', 0]] as const) {
      for (const text of ['250rb', '250rb cash']) {
        expect(sums(ruled(text, draft(words))), `${words} / ${text}`).toEqual({ rent: 250_000, paid })
        expect(sums(guarded(text, [reading()], draft(words))[0]), `AI ${words} / ${text}`).toEqual({ rent: 250_000, paid })
      }
      expect(sums(ruled('250rb lunas', draft(words))), words).toEqual({ rent: 250_000, paid: null })
      expect(sums(guarded('250rb lunas', [reading()], draft(words))[0]), words).toEqual({ rent: 250_000, paid: null })
    }
  })
})

describe('ordinary words are not doubts about the money', () => {
  const FINE = [
    'ktp belum difoto',
    'kamar 1a depan',
    'kamar depan',
    'minggu depan mau lagi',
    'dulu pernah nginap',
    'akhirnya jadi masuk',
    'bon sudah dikasih',
    'titip motor',
    'titip kunci',
    'sudah diproses',
    'nanti keluar tgl 31',
    'nanti tambah lagi',
    'tf siang tadi',
    'tf tadi pagi',
  ]
  it.each(FINE)('250rb lunas cash, %s', (words) => {
    for (const joint of [' ', ', ']) {
      const text = `check in kamar 1a 1 malam 250rb lunas cash${joint}${words}`
      for (const e of [ruled(text), guarded(text, [reading()])[0]]) {
        expect(sums(e), text).toEqual({ rent: 250_000, paid: null })
        expect(e.warnings, text).toBeUndefined()
      }
    }
  })

  it('a clause of its own about something else gives way to "lunas" beside the rent', () => {
    for (const words of ['motornya nanti malam baru datang', 'besok tamunya pindah', 'kamarnya belum sempat dibersihkan']) {
      expect(sums(ruled(`check in kamar 1a 1 malam 250rb lunas cash, ${words}`)), words).toEqual({ rent: 250_000, paid: null })
    }
  })

  it.each([
    ['belum bayar', 250_000, 0],
    ['ktp ada, bayar belum', 250_000, 0],
    ['ktp belum, bayar belum', 250_000, 0],
    ['titip motor belum bayar', 250_000, 0],
    ['bon dulu', 250_000, 0],
    ['bayar nanti sore', 250_000, 0],
    ['tf nanti siang', 250_000, 0],
    ['bukti tf pending', 250_000, 0],
    ['masih proses tf', 250_000, 0],
    ['kunci besok diambil sekalian bayar', 250_000, 0],
    ['foto bukti nyusul', 250_000, 0],
    ['nanti ditambah', 250_000, 0],
    // money held, not a motorbike: only that part, and the rent is left to the person
    ['titip 100rb', null, 100_000],
  ])('still a doubt: %s', (words, rent, paid) => {
    for (const before of ['250rb lunas cash ', '250rb cash ', '250rb, ']) {
      const e = ruled(`check in kamar 1a 1 malam ${before}${words}`)
      expect(sums(e), before).toEqual({ rent, paid })
      expect(e.warnings?.length, before).toBeGreaterThan(0)
      if (rent !== null) expect(guarded(`check in kamar 1a 1 malam ${before}${words}`, [reading()])[0].paid_amount, before).toBe(0)
    }
  })

  it('"belum masuk" may be the transfer: nothing received, with a warning', () => {
    for (const before of ['250rb lunas tf ', '250rb tf ', '250rb, ']) {
      const text = `check in kamar 1a 1 malam ${before}belum masuk`
      for (const e of [ruled(text), guarded(text, [reading()])[0]]) {
        expect(e.paid_amount, before).toBe(0)
        expect(warned(e), before).toContain('"belum"')
      }
    }
  })

  it('without "lunas", a word that may be about the money stays a doubt', () => {
    for (const words of ['nanti tambah lagi', 'sudah diproses', 'nanti keluar']) expect(sums(ruled(`check in kamar 1a 1 malam 250rb cash ${words}`)), words).toEqual({ rent: 250_000, paid: 0 })
  })

  it.each(['hari ini dan besok', 'sampai besok', 'tgl 28 sampai 31', '28-31', 'sampai hari jumat', 'masuk besok', 'keluar tgl 31', 'nanti keluar tgl 31', 'ktp belum difoto', 'kamar depan', 'titip motor'])(
    'finds nothing in "%s"',
    (words) => {
      expect(findPaymentDoubts(words)).toEqual([])
    },
  )
})

describe('two rooms on one line: each clause goes to the room it names', () => {
  const two = [reading(), reading({ room: 'B3', rent_total: 300_000 })]
  it.each([
    'lunas 250rb kamar 1a, belum bayar 300rb kamar 3b',
    'lunas 250rb kamar 1a; belum bayar 300rb kamar 3b',
    'kamar 1a 250rb lunas, kamar 3b 300rb belum bayar',
    'kamar 1a 250rb lunas dan kamar 3b 300rb belum bayar',
    'lunas 250rb kamar 1a belum bayar 300rb kamar 3b',
    'belum bayar 300rb kamar 3b, lunas 250rb kamar 1a',
  ])('%s', (text) => {
    const out = guarded(text, two)
    expect(out.map(sums)).toEqual([{ rent: 250_000, paid: null }, { rent: 300_000, paid: 0 }])
    expect(out[0].warnings).toBeUndefined()
    expect(warned(out[1])).toContain('"belum"')
  })

  it('a doubt before the rooms is about both; one sum for two rooms is not the rent of each', () => {
    expect(guarded('belum bayar: kamar 1a 250rb cash, kamar 3b 300rb tf', two).map((e) => e.paid_amount)).toEqual([0, 0])
    const same = [reading(), reading({ room: 'B3' })]
    expect(guarded('kamar 1a dan 3b 250rb lunas', same).map((e) => e.paid_amount)).toEqual([0, 0])
    expect(guarded('kamar 1a dan 3b masing masing 250rb lunas', same).map((e) => e.paid_amount)).toEqual([null, null])
  })
})

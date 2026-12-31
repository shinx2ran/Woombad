import { describe, expect, it } from 'vitest'
import { guardPayments, parseIntakeByRules, type IntakeCheckIn, type IntakeEntry } from './intake'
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

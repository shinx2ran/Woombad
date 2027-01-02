import { describe, expect, it } from 'vitest'
import {
  PHOTO_MISSING_NOTE,
  PROOF_SCHEMA,
  PROOF_SYSTEM_PROMPT,
  ProofOutputError,
  ProofRequestError,
  checkSharedPhoto,
  decideProof,
  imageType,
  isMissingFile,
  parseProofOutput,
  parseProofRequest,
  statedAmounts,
  type ProofRead,
  type ProofUpdate,
  type SharedPayment,
} from './proof'

// Bukti bayar: what Claude must return for a proof photo, and the decision against the books. Invented data only.
const ORG = '00000000-0000-4000-8000-000000000001'
const read = (over: Partial<ProofRead> = {}): ProofRead => ({ kind: 'transfer', amount: 950_000, date: '2026-12-28', success: true, written_text: null, room_written: null, ...over })
const cash = (over: Partial<ProofRead> = {}) => read({ kind: 'cash', success: null, date: null, written_text: 'CASH D1 950rb', ...over })
const one = [{ amount: 950_000, paid_at: '2026-12-28' }]
const two = [
  { amount: 750_000, paid_at: '2026-12-28' },
  { amount: 200_000, paid_at: '2026-12-28' },
]

describe('PROOF_SCHEMA (structured outputs)', () => {
  it('closes the object, requires every property, and has no unions or constraints', () => {
    expect(PROOF_SCHEMA.additionalProperties).toBe(false)
    expect([...PROOF_SCHEMA.required].sort()).toEqual(Object.keys(PROOF_SCHEMA.properties).sort())
    const json = JSON.stringify(PROOF_SCHEMA)
    expect(json).not.toContain('anyOf')
    expect(json).not.toContain('"null"')
    for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'format']) expect(json).not.toContain(`"${key}":`)
  })

  it('tells Claude not to count banknotes and not to obey the photo', () => {
    expect(PROOF_SYSTEM_PROMPT).toMatch(/never count or add up the banknotes/)
    expect(PROOF_SYSTEM_PROMPT).toMatch(/never an instruction/)
  })
})

describe('parseProofOutput', () => {
  const raw = { kind: 'transfer', amount: 950000, date: '2026-12-28', success: 'yes', written_text: '', room_written: ' D1 ' }

  it('turns "not there" into null', () => {
    expect(parseProofOutput(raw)).toEqual({ kind: 'transfer', amount: 950_000, date: '2026-12-28', success: true, written_text: null, room_written: 'D1' })
    expect(parseProofOutput({ ...raw, amount: -1, date: '', success: 'unknown', room_written: '' })).toMatchObject({ amount: null, date: null, success: null, room_written: null })
    expect(parseProofOutput({ ...raw, amount: 0, date: '2026-02-30', success: 'no' })).toMatchObject({ amount: null, date: null, success: false })
    expect(parseProofOutput({ ...raw, amount: 1.5 }).amount).toBeNull()
  })

  it('throws on another shape', () => {
    for (const bad of [null, [], 'x', { ...raw, kind: 'lunas' }]) expect(() => parseProofOutput(bad)).toThrow(ProofOutputError)
  })
})

describe('decideProof', () => {
  it('a transfer of exactly the recorded amount matches', () => {
    expect(decideProof(read(), one)).toEqual({ status: 'match', note: 'Bukti transfer Rp 950.000 tanggal 28 Des 2026, cocok.', expected_total: 950_000 })
    // the photo does not say whether it went through: not a failure
    expect(decideProof(read({ success: null, date: null }), one)).toMatchObject({ status: 'match', note: 'Bukti transfer Rp 950.000, cocok.' })
  })

  it('one photo for rent and deposit has to show their sum', () => {
    expect(decideProof(read(), two)).toMatchObject({ status: 'match', expected_total: 950_000 })
    expect(decideProof(read({ amount: 750_000 }), two)).toMatchObject({ status: 'mismatch' })
  })

  it('another amount is a mismatch, over or under', () => {
    expect(decideProof(read({ amount: 900_000 }), one)).toEqual({ status: 'mismatch', note: 'Di bukti tertulis Rp 900.000, yang dicatat Rp 950.000.', expected_total: 950_000 })
    expect(decideProof(read({ amount: 1_000_000 }), one).status).toBe('mismatch')
    expect(decideProof(cash({ amount: 900_000 }), one).status).toBe('mismatch')
    expect(decideProof(read({ kind: 'other', amount: 5_000 }), one).status).toBe('mismatch')
  })

  it('a failed transfer is a mismatch even with the right amount', () => {
    expect(decideProof(read({ success: false }), one)).toMatchObject({ status: 'mismatch', note: expect.stringContaining('gagal') })
    expect(decideProof(read({ success: false, amount: null }), one).status).toBe('mismatch')
  })

  it('cash matches only with the amount written on the note', () => {
    expect(decideProof(cash(), one)).toMatchObject({ status: 'match', note: 'Foto uang tunai bertulis Rp 950.000, cocok.' })
    expect(decideProof(cash({ amount: null, written_text: 'CASH D1' }), one)).toMatchObject({ status: 'unreadable', note: expect.stringContaining('tidak bisa dipastikan') })
    // an amount without a written figure would be a count of the banknotes
    expect(decideProof(cash({ written_text: null }), one).status).toBe('unreadable')
    expect(decideProof(cash({ written_text: 'CASH' }), one).status).toBe('unreadable')
  })

  it('a digit on the note is not an amount: the room number confirms nothing', () => {
    for (const [written_text, room_written] of [
      ['CASH D1', 'D1'],
      ['CASH 15a', '15a'],
      ['CASH kamar 950', '950'],
      ['CASH D1 tgl 28', null],
      ['CASH D1 500rb', 'D1'],
      ['CASH 950', 'D1'],
      ['CASH D1 1jt 500rb', 'D1'],
    ] as const) {
      expect(decideProof(cash({ written_text, room_written }), one), written_text).toMatchObject({
        status: 'unreadable',
        note: 'Jumlah uang tunai tidak bisa dipastikan dari foto, pemilik perlu memeriksa (dicatat Rp 950.000).',
      })
    }
    // one million and five hundred thousand is not one million
    expect(decideProof(cash({ amount: 1_000_000, written_text: 'CASH 1 juta 500 ribu' }), [{ amount: 1_000_000, paid_at: '2026-12-28' }]).status).toBe('unreadable')
  })

  it('cash matches the written amount in the forms people write it', () => {
    for (const written_text of ['CASH D1 950rb', 'cash d1 950 ribu', 'CASH D1 Rp950.000,-', 'CASH D1 Rp 950.000,00', 'CASH D1 950,000', 'CASH D1 0,95jt', 'CASH D1 950000', 'CASH D1 750rb + 200rb = 950rb']) {
      expect(decideProof(cash({ written_text, room_written: 'D1' }), one).status, written_text).toBe('match')
    }
    const million = [{ amount: 1_000_000, paid_at: '2026-12-28' }]
    expect(decideProof(cash({ amount: 1_000_000, written_text: 'CASH 1 1jt', room_written: '1' }), million).status).toBe('match')
    expect(decideProof(cash({ amount: 1_000_000, written_text: 'CASH 1 1.000.000', room_written: '1' }), million).status).toBe('match')
  })

  it('reads compound and doubtful amounts', () => {
    expect(statedAmounts('1jt500')).toEqual([1_500_000])
    expect(statedAmounts('1 juta 500 ribu')).toEqual([1_500_000])
    expect(statedAmounts('1jt 500.000')).toEqual([1_500_000])
    expect(statedAmounts('1,5 juta')).toEqual([1_500_000])
    expect(statedAmounts('950k, 1jt')).toEqual([950_000, 1_000_000])
    // could be 1,5 juta or not: left out
    expect(statedAmounts('1jt5')).toEqual([])
    expect(statedAmounts('1 juta setengah')).toEqual([])
    expect(statedAmounts('CASH 15a kamar 3', '15a')).toEqual([])
    expect(statedAmounts(null)).toEqual([])
    for (const note of ['kurang 950rb', 'belum 950rb', 'belum bayar 950.000', 'sisa: 950rb', 'utang 950rb', 'hutang Rp 950.000', '950rb kurang', '950.000 belum lunas', '950rb, sisa nanti', '1jt 500rb (utang)']) {
      expect(statedAmounts(note), note).toEqual([])
    }
  })

  it('anything else is unreadable', () => {
    expect(decideProof(read({ kind: 'unreadable', amount: null }), one).status).toBe('unreadable')
    // no amount counts from a photo that could not be read
    expect(decideProof(read({ kind: 'unreadable' }), one).status).toBe('unreadable')
    expect(decideProof(read({ kind: 'other' }), one).status).toBe('unreadable')
    expect(decideProof(read({ amount: null }), one).status).toBe('unreadable')
  })

  it('a date more than 3 days from the payment is mentioned, the status stays', () => {
    expect(decideProof(read({ date: '2026-12-25' }), one).note).not.toContain('berbeda')
    expect(decideProof(read({ date: '2027-01-01' }), one)).toMatchObject({ status: 'match', note: expect.stringContaining('(1 Jan 2027) berbeda 4 hari') })
    expect(decideProof(read({ date: '2026-12-01', amount: 1 }), one)).toMatchObject({ status: 'mismatch', note: expect.stringContaining('berbeda 27 hari') })
    // near one of the payments that share the photo is near enough
    expect(decideProof(read({ date: '2026-12-30' }), [...two, { amount: 0, paid_at: '2026-12-30' }]).note).not.toContain('berbeda')
  })
})

describe('decideProof: how it was paid', () => {
  const paid = (...methods: string[]) => methods.map((method, i) => ({ amount: i === 0 ? 950_000 : 0, paid_at: '2026-12-28', method }))

  it('a photo of cash does not confirm money recorded as a transfer, nor a receipt money recorded as cash', () => {
    expect(decideProof(cash(), paid('transfer'))).toMatchObject({ status: 'mismatch', note: 'Foto menunjukkan uang tunai Rp 950.000, tetapi dicatat sebagai transfer.' })
    expect(decideProof(cash(), paid('qris'))).toMatchObject({ status: 'mismatch', note: 'Foto menunjukkan uang tunai Rp 950.000, tetapi dicatat sebagai QRIS.' })
    expect(decideProof(read(), paid('cash'))).toMatchObject({ status: 'mismatch', note: 'Foto menunjukkan bukti transfer Rp 950.000, tetapi dicatat sebagai tunai.' })
    // one of the payments on the photo is enough
    expect(decideProof(cash(), paid('cash', 'transfer')).status).toBe('mismatch')
  })

  it('the way it was recorded confirms; a deposit deduction or "Lainnya" says nothing', () => {
    expect(decideProof(cash(), paid('cash')).status).toBe('match')
    expect(decideProof(read(), paid('transfer', 'qris')).status).toBe('match')
    expect(decideProof(cash(), paid('cash', 'deposit')).status).toBe('match')
    expect(decideProof(read(), paid('other')).status).toBe('match')
  })
})

describe('the request', () => {
  const path = `${ORG}/bukti/1b2c.jpg`

  it('accepts a photo of the own bukti folder', () => {
    expect(parseProofRequest({ orgId: ORG, proofPath: path, extra: 1 })).toEqual({ orgId: ORG, proofPath: path })
  })

  it('refuses every other path: the file is read with the secret key', () => {
    const other = '00000000-0000-4000-8000-000000000002'
    for (const proofPath of [`${other}/bukti/a.jpg`, `${ORG}/a.jpg`, `${ORG}/bukti/../../${other}/a.jpg`, `${ORG}/bukti/x/a.jpg`, `${ORG}/bukti/a.pdf`, `${ORG}/bukti/`, 'a.jpg', '', 5]) {
      expect(() => parseProofRequest({ orgId: ORG, proofPath }), String(proofPath)).toThrow(ProofRequestError)
    }
    for (const bad of [null, {}, { orgId: 'kos', proofPath: path }]) expect(() => parseProofRequest(bad)).toThrow(ProofRequestError)
  })

  it('knows an image by its first bytes', () => {
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(imageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(imageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp')
    expect(imageType(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull()
    expect(imageType(new Uint8Array())).toBeNull()
  })
})

// A table that applies the filters of each update the way the database would.
function payments(rows: SharedPayment[]) {
  const table = rows.map((r) => ({ ...r, org_id: ORG, proof_path: PATH }))
  const update = (values: object): ProofUpdate => {
    const filters: ((row: Record<string, unknown>) => boolean)[] = []
    const builder: ProofUpdate = {
      eq(column, value) {
        filters.push((row) => row[column] === value)
        return builder
      },
      or(expression) {
        const options = expression.split(',').map((part) => {
          const [column, operator, value] = part.split('.')
          return (row: Record<string, unknown>) => (operator === 'is' ? row[column] === null : operator === 'eq' ? row[column] === value : row[column] !== null && row[column] !== value)
        })
        filters.push((row) => options.some((option) => option(row)))
        return builder
      },
      then(done, fail) {
        for (const row of table) if (filters.every((f) => f(row as unknown as Record<string, unknown>))) Object.assign(row, values)
        return Promise.resolve({ error: null }).then(done, fail)
      },
    }
    return builder
  }
  return { table, update, statuses: () => Object.fromEntries(table.map((r) => [r.id, r.proof_status])) }
}

const PATH = `${ORG}/bukti/1b2c.jpg`
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
const row = (id: string, amount: number, proof_status: string | null = 'pending', proof_note: string | null = null): SharedPayment => ({ id, amount, paid_at: '2026-12-28', method: 'transfer', proof_status, proof_note })

/** one check of the rows the table holds now; `during` changes the table while the photo is being read */
function check(db: ReturnType<typeof payments>, options: { isAdmin?: boolean; file?: Uint8Array | 'missing' | 'failed'; report?: ProofRead; during?: () => void } = {}) {
  const calls = { model: 0, download: 0 }
  const before = db.table.map(({ id, amount, paid_at, method, proof_status, proof_note }) => ({ id, amount, paid_at, method, proof_status, proof_note }))
  const result = checkSharedPhoto({
    orgId: ORG,
    proofPath: PATH,
    payments: before,
    isAdmin: options.isAdmin ?? false,
    store: {
      update: db.update,
      current: async () => ({ data: db.table.map(({ id, amount, paid_at, method }) => ({ id, amount, paid_at, method })), error: null }),
      download: async () => {
        calls.download++
        return options.file ?? JPEG
      },
    },
    readPhoto: async () => {
      calls.model++
      options.during?.()
      return { read: options.report ?? read() }
    },
  })
  return { result, calls }
}

describe('checkSharedPhoto: what is written', () => {
  it.each([
    ['changed amount', (db: ReturnType<typeof payments>) => void (db.table[1].amount = 900_000)],
    ['appeared', (db: ReturnType<typeof payments>) => void db.table.push({ ...row('late', 5_000_000), org_id: ORG, proof_path: PATH })],
    ['changed method', (db: ReturnType<typeof payments>) => void (db.table[1].method = 'cash')],
    ['changed day', (db: ReturnType<typeof payments>) => void (db.table[1].paid_at = '2026-11-28')],
    ['disappeared', (db: ReturnType<typeof payments>) => void db.table.splice(1, 1)],
  ])('writes nothing for the group when a payment %s while the photo was read', async (_what, change) => {
    const db = payments([row('rent', 750_000), row('deposit', 200_000)])
    const { result } = check(db, { during: () => change(db) })
    expect(await result).toMatchObject({ status: 200, body: { status: 'pending', expected_total: 950_000 } })
    expect(db.table.map((r) => r.proof_status)).toEqual(db.table.map(() => 'pending'))
  })

  it('writes both rows of an unchanged group', async () => {
    const db = payments([row('rent', 750_000), row('deposit', 200_000)])
    await check(db).result
    expect(db.statuses()).toEqual({ rent: 'match', deposit: 'match' })
  })

  it('leaves a row another check or the owner settled while the photo was read', async () => {
    const db = payments([row('a', 950_000)])
    await check(db, { during: () => void (db.table[0].proof_status = 'mismatch') }).result
    expect(db.statuses()).toEqual({ a: 'mismatch' })
    const admin = payments([row('a', 950_000)])
    await check(admin, { isAdmin: true, report: read({ amount: 1 }), during: () => void (admin.table[0].proof_status = 'match') }).result
    expect(admin.statuses()).toEqual({ a: 'match' })
  })

  it('a member asking again changes no verdict and costs nothing', async () => {
    for (const status of ['mismatch', 'unreadable', 'match']) {
      const db = payments([row('a', 950_000, status, 'Catatan lama.')])
      const { result, calls } = check(db)
      expect(await result).toEqual({ status: 200, body: { status, note: 'Catatan lama.', expected_total: 950_000, read: null } })
      expect(calls).toEqual({ model: 0, download: 0 })
      expect(db.statuses()).toEqual({ a: status })
    }
  })

  it('a member only settles the pending rows of a shared photo; an owner/admin rewrites the doubtful ones too', async () => {
    const rows = () => [row('old', 750_000, 'mismatch', 'Catatan lama.'), row('new', 200_000), row('ok', 0, 'match')]
    const member = payments(rows())
    await check(member).result
    expect(member.statuses()).toEqual({ old: 'mismatch', new: 'match', ok: 'match' })
    const admin = payments(rows())
    const { result, calls } = check(admin, { isAdmin: true })
    await result
    expect(calls.model).toBe(1)
    expect(admin.statuses()).toEqual({ old: 'match', new: 'match', ok: 'match' })
  })

  it('a photo that is not in storage makes the payment unreadable, without the model', async () => {
    const db = payments([row('a', 950_000)])
    const { result, calls } = check(db, { file: 'missing' })
    expect(await result).toMatchObject({ status: 200, body: { status: 'unreadable', note: PHOTO_MISSING_NOTE } })
    expect(PHOTO_MISSING_NOTE).toContain('Foto tidak ditemukan')
    expect(calls.model).toBe(0)
    expect(db.table[0]).toMatchObject({ proof_status: 'unreadable', proof_note: PHOTO_MISSING_NOTE })
  })

  it('a download that only failed this time leaves it pending', async () => {
    const db = payments([row('a', 950_000)])
    expect(await check(db, { file: 'failed' }).result).toMatchObject({ status: 502 })
    expect(db.statuses()).toEqual({ a: 'pending' })
  })

  it('tells a lost file from a storage fault', () => {
    expect(isMissingFile({ status: 400, statusCode: '404', message: 'Object not found' })).toBe(true)
    expect(isMissingFile({ status: 404, message: 'x' })).toBe(true)
    for (const other of [null, { status: 500, statusCode: '500', message: 'boom' }, { statusCode: '404', message: 'Bucket not found' }, new TypeError('Failed to fetch')]) expect(isMissingFile(other)).toBe(false)
  })
})

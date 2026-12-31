import { describe, expect, it } from 'vitest'
import { PROOF_SCHEMA, PROOF_SYSTEM_PROMPT, ProofOutputError, ProofRequestError, decideProof, imageType, parseProofOutput, parseProofRequest, type ProofRead } from './proof'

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
    expect(decideProof(cash({ amount: null, written_text: 'CASH D1' }), one)).toMatchObject({ status: 'unreadable', note: expect.stringContaining('tidak ada jumlah') })
    // an amount without a written figure would be a count of the banknotes
    expect(decideProof(cash({ written_text: null }), one).status).toBe('unreadable')
    expect(decideProof(cash({ written_text: 'CASH' }), one).status).toBe('unreadable')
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

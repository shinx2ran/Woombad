import { describe, expect, it } from 'vitest'
import type { Lease, Payment, Tenant } from '../../types/db'
import {
  applyScanPrefill,
  currentStayFor,
  describeIdentity,
  describeRoom,
  EMPTY_TENANT_FORM,
  filterTenantsByProperty,
  tenantsForOneKos,
  findFormTenantMatches,
  findTenantMatches,
  firstMatchPerTenant,
  formToScanPrefill,
  formToTenantPayload,
  identityColumns,
  initialTenantForm,
  initials,
  leaseStayText,
  leasesOfTenant,
  matchesTenantSearch,
  paymentsOfLeases,
  tenantMatchMessage,
  tenantToForm,
  validateTenantForm,
} from './tenantUtils'

const ts = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }

function tenant(partial: Partial<Tenant> = {}): Tenant {
  return {
    id: 't1',
    org_id: 'o',
    property_id: 'kosA',
    full_name: 'Budi Santoso',
    nik: '3273010503900001',
    id_type: 'ktp',
    id_number: null,
    nationality: null,
    phone: '+6281234567801',
    gender: 'L',
    birth_place: 'Bandung',
    birth_date: '1990-03-05',
    address: null,
    religion: null,
    marital_status: null,
    occupation: 'Karyawan',
    emergency_contact_name: null,
    emergency_contact_phone: null,
    ktp_image_path: null,
    notes: null,
    ...ts,
    ...partial,
  }
}

function lease(partial: Partial<Lease>): Lease {
  return {
    id: 'l1',
    org_id: 'o',
    property_id: 'kosA',
    room_id: 'r1',
    tenant_id: 't1',
    period_type: 'monthly',
    price_per_period: 1_000_000,
    deposit_amount: 0,
    start_date: '2026-01-01',
    end_date: '2026-06-30',
    status: 'active',
    checkout_date: null,
    notes: null,
    ...ts,
    ...partial,
  }
}

describe('validateTenantForm', () => {
  it('requires a name and a kos', () => {
    const errors = validateTenantForm({ ...EMPTY_TENANT_FORM })
    expect(errors.full_name).toMatch(/wajib/i)
    expect(errors.property_id).toMatch(/kos/i)
  })

  it('accepts a minimal valid form', () => {
    expect(validateTenantForm({ ...EMPTY_TENANT_FORM, full_name: 'Siti', property_id: 'kosA' })).toEqual({})
  })

  it('flags a NIK that is not 16 digits (with the current length) and non-numeric NIK', () => {
    const base = { ...EMPTY_TENANT_FORM, full_name: 'Siti', property_id: 'kosA' }
    expect(validateTenantForm({ ...base, nik: '12345' }).nik).toContain('5 digit')
    expect(validateTenantForm({ ...base, nik: '3273 0105 0390 0001' })).toEqual({}) // spaces tolerated
    expect(validateTenantForm({ ...base, nik: '3273O10503900001' }).nik).toMatch(/angka/)
  })

  it('validates phone numbers (normalised) and birth date', () => {
    const base = { ...EMPTY_TENANT_FORM, full_name: 'Siti', property_id: 'kosA' }
    expect(validateTenantForm({ ...base, phone: '0812-3456-7890' })).toEqual({})
    expect(validateTenantForm({ ...base, phone: '12' }).phone).toBeDefined()
    expect(validateTenantForm({ ...base, phone: 'abc' }).phone).toBeDefined()
    expect(validateTenantForm({ ...base, emergency_contact_phone: '08' }).emergency_contact_phone).toBeDefined()
    expect(validateTenantForm({ ...base, birth_date: '2026-02-30' }).birth_date).toBeDefined()
    expect(validateTenantForm({ ...base, birth_date: '2024-02-29' })).toEqual({})
  })
})

describe('formToTenantPayload / tenantToForm', () => {
  it('normalises phones to +62 and turns blanks into null', () => {
    const payload = formToTenantPayload({
      ...EMPTY_TENANT_FORM,
      full_name: '  Budi Santoso ',
      phone: '0812-3456-7801',
      emergency_contact_phone: '62 813 0000 1111',
      nik: '3273 0105 0390 0001',
      property_id: 'kosA',
      gender: 'L',
    })
    expect(payload.full_name).toBe('Budi Santoso')
    expect(payload.phone).toBe('+6281234567801')
    expect(payload.emergency_contact_phone).toBe('+6281300001111')
    expect(payload.nik).toBe('3273010503900001')
    expect(payload.gender).toBe('L')
    expect(payload.address).toBeNull()
    expect(payload.religion).toBeNull()
    expect(payload.ktp_image_path).toBeNull()
  })

  it('round-trips a row through the form', () => {
    const t = tenant({ address: 'Jl. Melati 1', gender: null })
    const form = tenantToForm(t)
    expect(form.gender).toBe('')
    expect(form.address).toBe('Jl. Melati 1')
    const back = formToTenantPayload(form)
    expect(back.full_name).toBe(t.full_name)
    expect(back.nik).toBe(t.nik)
    expect(back.phone).toBe(t.phone)
    expect(back.gender).toBeNull()
    expect(back.property_id).toBe('kosA')
  })

  it('initialTenantForm preselects the global kos, or the only kos, otherwise nothing', () => {
    const props = [{ id: 'a' }, { id: 'b' }]
    expect(initialTenantForm('b', props).property_id).toBe('b')
    expect(initialTenantForm('all', props).property_id).toBe('')
    expect(initialTenantForm('zzz', props).property_id).toBe('')
    expect(initialTenantForm('all', [{ id: 'only' }]).property_id).toBe('only')
  })
})

describe('matchesTenantSearch', () => {
  const t = tenant()
  it('matches name case-insensitively, NIK and phone (local or international form)', () => {
    expect(matchesTenantSearch(t, 'budi')).toBe(true)
    expect(matchesTenantSearch(t, 'SANTOSO')).toBe(true)
    expect(matchesTenantSearch(t, '327301')).toBe(true)
    expect(matchesTenantSearch(t, '0812 3456')).toBe(true)
    expect(matchesTenantSearch(t, '+62812')).toBe(true)
    expect(matchesTenantSearch(t, '  ')).toBe(true)
    expect(matchesTenantSearch(t, 'siti')).toBe(false)
    expect(matchesTenantSearch(t, '999')).toBe(false)
  })
  it('does not match phone/NIK when they are null', () => {
    expect(matchesTenantSearch(tenant({ nik: null, phone: null }), '0812')).toBe(false)
  })
})

describe('filterTenantsByProperty', () => {
  const rows = [tenant({ id: '1', property_id: 'a' }), tenant({ id: '2', property_id: 'b' }), tenant({ id: '3', property_id: null })]
  it('shows unassigned tenants only with "Semua kos"', () => {
    expect(filterTenantsByProperty(rows, ['a', 'b'], 'all').map((t) => t.id)).toEqual(['1', '2', '3'])
    expect(filterTenantsByProperty(rows, ['a'], 'a').map((t) => t.id)).toEqual(['1'])
  })
})

describe('tenantsForOneKos (SPEC 7.41)', () => {
  it('her kos, no kos, and who has a stay in her kos; not a tenant who only stays elsewhere', () => {
    const rows = [{ id: 'own', property_id: 'a' }, { id: 'back', property_id: 'b' }, { id: 'other', property_id: 'b' }, { id: 'none', property_id: null }]
    const stays = [{ tenant_id: 'back', property_id: 'a' }, { tenant_id: 'other', property_id: 'b' }]
    expect(tenantsForOneKos(rows, stays, 'a').map((t) => t.id)).toEqual(['own', 'back', 'none'])
  })
})

describe('currentStayFor', () => {
  const today = '2026-03-15'
  it('returns the occupying active lease', () => {
    const stay = currentStayFor('t1', [lease({})], today)
    expect(stay?.kind).toBe('occupied')
  })
  it('keeps an active lease occupied even after end_date (until checkout)', () => {
    const stay = currentStayFor('t1', [lease({ end_date: '2026-02-01' })], today)
    expect(stay?.kind).toBe('occupied')
  })
  it('reports a future active lease as reserved and ignores ended/cancelled ones', () => {
    const leases = [
      lease({ id: 'old', status: 'ended', end_date: '2026-02-01', checkout_date: '2026-02-01' }),
      lease({ id: 'x', status: 'cancelled' }),
      lease({ id: 'future', start_date: '2026-04-01', end_date: '2026-04-30' }),
    ]
    const stay = currentStayFor('t1', leases, today)
    expect(stay?.kind).toBe('reserved')
    expect(stay?.lease.id).toBe('future')
  })
  it('returns null when the tenant has no lease / only ended leases / someone else\'s leases', () => {
    expect(currentStayFor('t1', [], today)).toBeNull()
    expect(currentStayFor('t1', [lease({ status: 'ended', checkout_date: '2026-03-01' })], today)).toBeNull()
    expect(currentStayFor('t1', [lease({ tenant_id: 't2' })], today)).toBeNull()
  })
})

describe('history helpers', () => {
  it('leasesOfTenant sorts newest first; paymentsOfLeases filters by lease and sorts by paid_at desc', () => {
    const leases = [lease({ id: 'a', start_date: '2025-01-01' }), lease({ id: 'b', start_date: '2026-01-01' }), lease({ id: 'c', tenant_id: 't2' })]
    expect(leasesOfTenant('t1', leases).map((l) => l.id)).toEqual(['b', 'a'])
    const pay = (id: string, lease_id: string | null, paid_at: string): Payment => ({
      id,
      org_id: 'o',
      property_id: 'kosA',
      invoice_id: null,
      lease_id,
      amount: 1,
      paid_at,
      method: 'cash',
      kind: 'deposit',
      notes: null,
      created_by: null,
      created_at: ts.created_at,
    })
    const payments = [pay('p1', 'a', '2025-01-02'), pay('p2', 'c', '2026-02-02'), pay('p3', 'b', '2026-01-02'), pay('p4', null, '2026-03-02')]
    expect(paymentsOfLeases(['a', 'b'], payments).map((p) => p.id)).toEqual(['p3', 'p1'])
  })

  it('leaseStayText shows check-in – check-out: end_date + 1, or the real checkout_date as is (SPEC 7.3)', () => {
    // 2 nights from 15 Okt: last night 16 Okt, check-out 17 Okt
    expect(leaseStayText(lease({ start_date: '2026-10-15', end_date: '2026-10-16' }))).toBe('15 Okt – 17 Okt 2026')
    // one month from 15 Okt: last night 14 Nov, check-out 15 Nov
    expect(leaseStayText(lease({ start_date: '2026-10-15', end_date: '2026-11-14' }))).toBe('15 Okt – 15 Nov 2026')
    // across the new year the start keeps its year
    expect(leaseStayText(lease({ start_date: '2026-12-28', end_date: '2027-01-01' }))).toBe('28 Des 2026 – 2 Jan 2027')
    // an ended lease: checkout_date is already the check-out day
    expect(leaseStayText(lease({ status: 'ended', start_date: '2026-01-01', end_date: '2026-06-30', checkout_date: '2026-05-20' }))).toBe('1 Jan – 20 Mei 2026')
    expect(leaseStayText(lease({ status: 'ended', start_date: '2026-12-01', end_date: '2027-01-31', checkout_date: '2027-01-05' }))).toBe('1 Des 2026 – 5 Jan 2027')
  })

  it('leaseStayText: a booking cancelled before any night (end_date clamped to start_date) shows no stay range', () => {
    // cancelled before / on the start day 20 Okt: end_date = start_date only for the DB check
    expect(leaseStayText(lease({ status: 'cancelled', start_date: '2026-10-20', end_date: '2026-10-20' }))).toBe('20 Okt 2026 · belum menginap')
    // a cancelled lease with nights left on it keeps check-in – check-out
    expect(leaseStayText(lease({ status: 'cancelled', start_date: '2026-10-20', end_date: '2026-10-21' }))).toBe('20 Okt – 22 Okt 2026')
    // an active / ended lease of one night is a real stay
    expect(leaseStayText(lease({ status: 'active', start_date: '2026-10-20', end_date: '2026-10-20' }))).toBe('20 Okt – 21 Okt 2026')
  })

  it('describeRoom falls back when room / kos are missing', () => {
    const l = lease({ room_id: 'r1', property_id: 'kosA' })
    expect(describeRoom(l, [{ id: 'r1', name: 'A1' }], [{ id: 'kosA', name: 'Kos Melati' }])).toBe('A1 · Kos Melati')
    expect(describeRoom(l, [], [{ id: 'kosA', name: 'Kos Melati' }])).toBe('Kamar? · Kos Melati')
    expect(describeRoom(l, [{ id: 'r1', name: 'A1' }], [])).toBe('A1')
  })

  it('initials', () => {
    expect(initials('Budi Santoso')).toBe('BS')
    expect(initials('Siti')).toBe('S')
    expect(initials('  ')).toBe('?')
    expect(initials('Agus Dwi Pratama')).toBe('AP')
  })
})

describe('identity columns (KTP / Paspor / Lainnya)', () => {
  const base = { ...EMPTY_TENANT_FORM, full_name: 'John Smith', property_id: 'kosA' }

  it('KTP keeps the NIK and clears passport columns', () => {
    const p = formToTenantPayload({ ...base, id_type: 'ktp', nik: '3273 0105 0390 0001', id_number: 'N123', nationality: 'AUS' })
    expect(p).toMatchObject({ id_type: 'ktp', nik: '3273010503900001', id_number: null, nationality: null })
  })

  it('passport keeps id_number (upper-cased, no spaces) + nationality code and clears nik', () => {
    const p = formToTenantPayload({ ...base, id_type: 'passport', nik: '3273010503900001', id_number: ' n123 4567 ', nationality: 'aus' })
    expect(p).toMatchObject({ id_type: 'passport', nik: null, id_number: 'N1234567', nationality: 'AUS' })
    expect(formToTenantPayload({ ...base, id_type: 'passport', nationality: 'Australia' }).nationality).toBe('Australia')
    expect(formToTenantPayload({ ...base, id_type: 'passport' })).toMatchObject({ id_number: null, nationality: null })
  })

  it('other keeps only id_number', () => {
    expect(identityColumns({ id_type: 'other', nik: '1', id_number: 'sim-123', nationality: 'AUS' })).toEqual({ id_type: 'other', nik: null, id_number: 'SIM-123', nationality: null })
  })

  it('round-trips a passport row through the form', () => {
    const t = tenant({ id_type: 'passport', nik: null, id_number: 'N1234567', nationality: 'AUS' })
    const form = tenantToForm(t)
    expect(form).toMatchObject({ id_type: 'passport', nik: '', id_number: 'N1234567', nationality: 'AUS' })
    expect(formToTenantPayload(form)).toMatchObject({ id_type: 'passport', nik: null, id_number: 'N1234567', nationality: 'AUS' })
  })

  it('validates the number of the selected document only', () => {
    expect(validateTenantForm({ ...base, id_type: 'passport', nik: 'abc', id_number: 'N1234567' })).toEqual({})
    expect(validateTenantForm({ ...base, id_type: 'passport', id_number: 'N1' }).id_number).toMatch(/paspor/i)
    expect(validateTenantForm({ ...base, id_type: 'passport', id_number: 'N12#4567' }).id_number).toBeDefined()
    expect(validateTenantForm({ ...base, id_type: 'passport', nationality: '123' }).nationality).toBeDefined()
    expect(validateTenantForm({ ...base, id_type: 'passport', nationality: 'AUS' })).toEqual({})
    expect(validateTenantForm({ ...base, id_type: 'other', id_number: 'SIM-12345' })).toEqual({})
    expect(validateTenantForm({ ...base, id_type: 'ktp', nik: '12345' }).nik).toBeDefined()
  })

  it('describeIdentity labels the document and its number', () => {
    expect(describeIdentity(tenant())).toEqual({ label: 'KTP', number: '3273010503900001', text: 'KTP 3273010503900001' })
    expect(describeIdentity(tenant({ id_type: 'passport', nik: null, id_number: 'N1234567', nationality: 'AUS' })).text).toBe('Paspor N1234567 · AUS')
    expect(describeIdentity(tenant({ id_type: 'passport', nik: null, id_number: 'N1234567', nationality: null })).text).toBe('Paspor N1234567')
    expect(describeIdentity(tenant({ id_type: 'other', nik: null, id_number: 'X1' })).text).toBe('Lainnya X1')
    expect(describeIdentity(tenant({ nik: null }))).toEqual({ label: 'KTP', number: null, text: null })
  })

  it('search also matches the passport number', () => {
    const t = tenant({ id_type: 'passport', nik: null, id_number: 'N1234567' })
    expect(matchesTenantSearch(t, 'n1234')).toBe(true)
    expect(matchesTenantSearch(t, '3273')).toBe(false)
  })

  it('an alphanumeric passport query never matches through phone digits', () => {
    const smith = tenant({ id: 'js', full_name: 'John Robert Smith', id_type: 'passport', nik: null, id_number: 'PA1234567', phone: null })
    const budi = tenant({ phone: '+6281234567801' }) // phone contains 1234
    expect(matchesTenantSearch(smith, 'pa1234')).toBe(true)
    expect(matchesTenantSearch(budi, 'pa1234')).toBe(false)
    expect(matchesTenantSearch(smith, 'PA 1234 567')).toBe(true) // spaces ignored, case-insensitive
    expect(matchesTenantSearch(tenant({ id_type: 'passport', nik: null, id_number: 'pa1234567' }), 'PA1234')).toBe(true)
    // phone-looking queries still search the phone
    expect(matchesTenantSearch(budi, '1234')).toBe(true)
    expect(matchesTenantSearch(budi, '(0812) 345-67')).toBe(true)
    expect(matchesTenantSearch(budi, '12')).toBe(false) // fewer than 3 digits: no phone match
  })
})

describe('scanner glue', () => {
  it('formToScanPrefill turns empty strings into undefined and keeps id_type', () => {
    const cur = formToScanPrefill({ ...EMPTY_TENANT_FORM, full_name: 'Budi', id_type: 'passport' })
    expect(cur).toMatchObject({ id_type: 'passport', full_name: 'Budi' })
    expect(cur.nik).toBeUndefined()
    expect(cur.gender).toBeUndefined()
  })

  it('applyScanPrefill switches the document type, writes present fields and never touches phone', () => {
    const current = { ...EMPTY_TENANT_FORM, full_name: 'Budi S', phone: '0812', nik: '3273010503900001' }
    const next = applyScanPrefill(current, { id_type: 'passport', id_number: 'N1234567', nationality: 'AUS', gender: 'P', address: 'Jl. Melati' })
    expect(next.full_name).toBe('Budi S')
    expect(next.id_type).toBe('passport')
    expect(next.id_number).toBe('N1234567')
    expect(next.nationality).toBe('AUS')
    expect(next.gender).toBe('P')
    expect(next.address).toBe('Jl. Melati')
    expect(next.phone).toBe('0812')
    expect(next.nik).toBe('3273010503900001') // kept in the form; identityColumns drops it on save
    const ktp = applyScanPrefill(next, { id_type: 'ktp', nik: '1111111111111111', full_name: 'Budi Santoso' })
    expect(ktp.id_type).toBe('ktp')
    expect(ktp.nik).toBe('1111111111111111')
    expect(ktp.full_name).toBe('Budi Santoso')
  })

  it('a declined type switch (prefill keeps the current type) keeps the stored NIK in the saved payload', () => {
    const current = { ...EMPTY_TENANT_FORM, property_id: 'kosA', nik: '3273011501900003' }
    // what the scanner hands over when "Jenis identitas: KTP → Paspor" stays unchecked
    const next = applyScanPrefill(current, { id_type: 'ktp', full_name: 'John Robert Smith', gender: 'L' })
    const payload = formToTenantPayload(next)
    expect(payload).toMatchObject({ id_type: 'ktp', nik: '3273011501900003', id_number: null, nationality: null, full_name: 'John Robert Smith', gender: 'L' })
    // accepted: the passport columns are saved and the NIK is cleared
    const switched = formToTenantPayload(applyScanPrefill(current, { id_type: 'passport', id_number: 'pa1234567', nationality: 'aus' }))
    expect(switched).toMatchObject({ id_type: 'passport', nik: null, id_number: 'PA1234567', nationality: 'AUS' })
  })
})

describe('findTenantMatches', () => {
  const budi = tenant({ id: 'budi', full_name: 'Budi Santoso', phone: '+6281234567801', nik: '3273010503900001' })
  const sari = tenant({ id: 'sari', full_name: 'Sari Dewi', phone: '+6281299990000', nik: null, id_type: 'passport', id_number: 'N1234567' })
  const all = [budi, sari]
  const none = { phone: '', nik: '', idNumber: '' }

  it('treats 0812…, 62812… and +62 812… as the same phone', () => {
    for (const phone of ['0812-3456-7801', '081234567801', '6281234567801', '+62 812 3456 7801']) {
      expect(findTenantMatches(all, { ...none, phone })).toEqual([{ tenant: budi, by: 'phone' }])
    }
    expect(findTenantMatches(all, { ...none, phone: '0812-3456-7802' })).toEqual([])
  })

  it('matches a NIK or a document number ignoring spaces and case', () => {
    expect(findTenantMatches(all, { ...none, nik: ' 3273 0105 0390 0001 ' })).toEqual([{ tenant: budi, by: 'nik' }])
    expect(findTenantMatches(all, { ...none, idNumber: ' n 1234567' })).toEqual([{ tenant: sari, by: 'id_number' }])
    expect(findTenantMatches(all, { ...none, nik: '3273010503900002' })).toEqual([])
  })

  it('never matches empty values, even against tenants with empty columns', () => {
    const blank = tenant({ id: 'x', phone: null, nik: null, id_number: null })
    expect(findTenantMatches([blank, { ...blank, id: 'y', phone: '' }], { phone: '', nik: '  ', idNumber: '' })).toEqual([])
    expect(findTenantMatches([blank], { phone: '+', nik: '', idNumber: '' })).toEqual([])
  })

  it('never matches the tenant being edited, but does match another one', () => {
    expect(findTenantMatches(all, { ...none, phone: '081234567801' }, 'budi')).toEqual([])
    expect(findTenantMatches([budi, tenant({ id: 'dupe', full_name: 'Budi Lagi' })], { ...none, phone: '081234567801' }, 'budi').map((m) => m.tenant.id)).toEqual([
      'dupe',
    ])
  })

  it('writes the warning per matched value', () => {
    expect(tenantMatchMessage({ tenant: budi, by: 'phone' })).toBe('Sudah ada penyewa dengan no. HP ini: Budi Santoso.')
    expect(tenantMatchMessage({ tenant: budi, by: 'nik' })).toBe('Sudah ada penyewa dengan NIK ini: Budi Santoso.')
    expect(tenantMatchMessage({ tenant: sari, by: 'id_number' })).toBe('Sudah ada penyewa dengan nomor dokumen ini: Sari Dewi.')
  })

  it('compares the number of the form\'s own document type and lists a person once', () => {
    const ktpForm = { ...EMPTY_TENANT_FORM, id_type: 'ktp' as const, nik: '3273010503900001', id_number: 'N1234567', phone: '081234567801' }
    expect(findFormTenantMatches(all, ktpForm).map((m) => m.by)).toEqual(['phone', 'nik'])
    expect(firstMatchPerTenant(findFormTenantMatches(all, ktpForm)).map((m) => m.by)).toEqual(['phone'])
    const passportForm = { ...EMPTY_TENANT_FORM, id_type: 'passport' as const, nik: '3273010503900001', id_number: 'n1234567' }
    expect(findFormTenantMatches(all, passportForm).map((m) => [m.tenant.id, m.by])).toEqual([['sari', 'id_number']])
  })
})

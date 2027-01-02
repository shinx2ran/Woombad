import { describe, expect, it } from 'vitest'
import { LocalRepo, emptyLocalDb } from './localRepo'
import {
  DELETE_DENIED_MESSAGE,
  IN_USE_MESSAGE,
  KOS_HELD_BY_MEMBER_MESSAGE,
  LEASE_OVERLAP_MESSAGE,
  REVISE_CHECKOUT_BEFORE_START_MESSAGE,
  REVISE_CHECKOUT_FUTURE_MESSAGE,
  REVISE_CHECKOUT_INCOMPLETE_MESSAGE,
  REVISE_CHECKOUT_NOT_ENDED_MESSAGE,
  REVISE_CHECKOUT_SAME_DATE_MESSAGE,
  StaleWriteError,
  UPDATE_DENIED_MESSAGE,
  VOID_PAID_INVOICE_MESSAGE,
} from './types'

async function setup() {
  const repo = new LocalRepo(emptyLocalDb())
  const invoice = (id: string) => ({
    id,
    org_id: 'o1',
    property_id: 'P1',
    lease_id: 'L1',
    invoice_number: id,
    period_type: null,
    period_start: '2026-10-01',
    period_end: '2026-10-31',
    quantity: 1,
    base_amount: 1_000_000,
    addons_amount: 0,
    extra_amount: 0,
    discount_amount: 0,
    total_amount: 1_000_000,
    due_date: '2026-10-01',
    status: 'unpaid' as const,
    notes: null,
  })
  await repo.insertMany('invoices', [invoice('paid-dp'), invoice('no-pay'), invoice('other-only')])
  const pay = (invoice_id: string | null, kind: 'rent' | 'other') => ({
    org_id: 'o1',
    property_id: 'P1',
    invoice_id,
    lease_id: 'L1',
    amount: 300_000,
    paid_at: '2026-09-20',
    method: 'cash' as const,
    kind,
    notes: null,
    created_by: null,
  })
  await repo.insertMany('payments', [pay('paid-dp', 'rent'), pay(null, 'other')])
  return repo
}

describe('LocalRepo mirrors the database', () => {
  it('refuses to void an invoice that has a rent payment (invoices_void_guard)', async () => {
    const repo = await setup()
    await expect(repo.update('invoices', 'paid-dp', { status: 'void' })).rejects.toThrow(VOID_PAID_INVOICE_MESSAGE)
    expect((await repo.get('invoices', 'paid-dp'))?.status).toBe('unpaid')
    // closing it at the paid amount is fine
    await expect(repo.update('invoices', 'paid-dp', { total_amount: 300_000, discount_amount: 700_000, status: 'paid' })).resolves.toMatchObject({ status: 'paid' })
  })

  it('voids an invoice without rent payments, and an already void one stays editable', async () => {
    const repo = await setup()
    await expect(repo.update('invoices', 'no-pay', { status: 'void' })).resolves.toMatchObject({ status: 'void' })
    await expect(repo.update('invoices', 'no-pay', { status: 'void', notes: 'x' })).resolves.toMatchObject({ notes: 'x' })
    await expect(repo.update('invoices', 'other-only', { status: 'void' })).resolves.toMatchObject({ status: 'void' })
  })

  it('update/remove of a missing row (or another organisation) is an error, never a silent no-op', async () => {
    const repo = await setup()
    await expect(repo.update('invoices', 'nope', { notes: 'x' })).rejects.toThrow(UPDATE_DENIED_MESSAGE)
    await expect(repo.remove('invoices', 'nope')).rejects.toThrow(DELETE_DENIED_MESSAGE)
    await expect(repo.remove('invoices', 'no-pay', 'other-org')).rejects.toThrow(DELETE_DENIED_MESSAGE)
    await repo.remove('invoices', 'no-pay', 'o1')
    expect(await repo.get('invoices', 'no-pay')).toBeNull()
    await expect(repo.remove('invoices', 'no-pay', 'o1')).rejects.toThrow(DELETE_DENIED_MESSAGE)
  })

  it('a row still referenced cannot be deleted (ON DELETE RESTRICT)', async () => {
    const repo = await setup()
    await expect(repo.remove('invoices', 'paid-dp')).rejects.toThrow(IN_USE_MESSAGE)
    expect(await repo.get('invoices', 'paid-dp')).not.toBeNull()
  })
})

describe('LocalRepo: "Hanya input"', () => {
  it('limits staff only, and a role other than staff clears it', async () => {
    const repo = new LocalRepo(emptyLocalDb())
    await repo.insert('organization_members', { org_id: 'org-1', user_id: 'owner', email: null, role: 'owner' })
    await repo.insert('organization_members', { org_id: 'org-1', user_id: 'bibi', email: null, role: 'staff' })
    const bibi = async () => (await repo.list('organization_members', { where: { user_id: 'bibi' } }))[0]

    await expect(repo.setMemberInputOnly('org-1', 'owner', true)).rejects.toThrow('Hanya staf')
    await expect(repo.setMemberInputOnly('org-1', 'nobody', true)).rejects.toThrow('Anggota tidak ditemukan.')

    await repo.setMemberInputOnly('org-1', 'bibi', true)
    expect((await bibi()).input_only).toBe(true)
    await repo.setMemberRole('org-1', 'bibi', 'staff')
    expect((await bibi()).input_only).toBe(true)
    await repo.setMemberRole('org-1', 'bibi', 'admin')
    expect((await bibi()).input_only).toBe(false)
  })
})

describe('LocalRepo: "Boleh koreksi harga & tanggal"', () => {
  it('flags staff only, independent of "Hanya input", and a role other than staff clears it', async () => {
    const repo = new LocalRepo(emptyLocalDb())
    await repo.insert('organization_members', { org_id: 'org-1', user_id: 'owner', email: null, role: 'owner' })
    await repo.insert('organization_members', { org_id: 'org-1', user_id: 'bibi', email: null, role: 'staff' })
    const bibi = async () => (await repo.list('organization_members', { where: { user_id: 'bibi' } }))[0]

    await expect(repo.setMemberCanCorrect('org-1', 'owner', true)).rejects.toThrow('Hanya staf')
    await expect(repo.setMemberCanCorrect('org-1', 'nobody', true)).rejects.toThrow('Anggota tidak ditemukan.')

    await repo.setMemberCanCorrect('org-1', 'bibi', true)
    expect((await bibi()).can_correct).toBe(true)
    expect((await bibi()).input_only).toBeUndefined()
    await repo.setMemberRole('org-1', 'bibi', 'staff')
    expect((await bibi()).can_correct).toBe(true)
    await repo.setMemberRole('org-1', 'bibi', 'admin')
    expect((await bibi()).can_correct).toBe(false)
  })
})

describe('LocalRepo: "Staf untuk satu kos" (SPEC 7.41)', () => {
  async function twoOrgs() {
    const repo = new LocalRepo(emptyLocalDb())
    const kos = { address: null, notes: null, payment_info: null, logo_path: null }
    await repo.insert('properties', { ...kos, id: 'k1', org_id: 'org-1', name: 'Kos Melati' })
    await repo.insert('properties', { ...kos, id: 'asing', org_id: 'org-2', name: 'Kos Lain' })
    await repo.insert('organization_members', { org_id: 'org-1', user_id: 'owner', email: null, role: 'owner' })
    await repo.insert('organization_members', { org_id: 'org-1', user_id: 'bibi', email: null, role: 'staff' })
    return repo
  }
  const bibi = async (repo: LocalRepo) => (await repo.list('organization_members', { where: { user_id: 'bibi' } }))[0]

  it('ties staff only to a kos of the organisation; null and a role other than staff lift it', async () => {
    const repo = await twoOrgs()
    await expect(repo.setMemberProperty('org-1', 'owner', 'k1')).rejects.toThrow('Hanya staf yang bisa dibatasi ke satu kos.')
    await expect(repo.setMemberProperty('org-1', 'nobody', 'k1')).rejects.toThrow('Anggota tidak ditemukan.')
    await expect(repo.setMemberProperty('org-1', 'bibi', 'asing')).rejects.toThrow('Kos tidak ditemukan.')

    await repo.setMemberProperty('org-1', 'bibi', 'k1')
    expect((await bibi(repo)).property_id).toBe('k1')
    await repo.setMemberProperty('org-1', 'bibi', null)
    expect((await bibi(repo)).property_id).toBeNull()

    await repo.setMemberProperty('org-1', 'bibi', 'k1')
    await repo.setMemberRole('org-1', 'bibi', 'staff')
    expect((await bibi(repo)).property_id).toBe('k1')
    await repo.setMemberRole('org-1', 'bibi', 'admin')
    expect((await bibi(repo)).property_id).toBeNull()
  })

  it('stores the kos of a staff code and refuses one on an admin code or of another organisation', async () => {
    const repo = await twoOrgs()
    const access = { inputOnly: false, canCorrect: false }
    await repo.createInvitation('org-1', 'staff', 'Bibi', { ...access, propertyId: 'k1' })
    await repo.createInvitation('org-1', 'staff', 'Semua', access)
    await expect(repo.createInvitation('org-1', 'admin', null, { ...access, propertyId: 'k1' })).rejects.toThrow('Hanya staf yang bisa dibatasi ke satu kos.')
    await expect(repo.createInvitation('org-1', 'staff', null, { ...access, propertyId: 'asing' })).rejects.toThrow('Kos tidak ditemukan.')
    const codes = await repo.list('invitations')
    expect(codes.map((i) => [i.label, i.property_id]).sort()).toEqual([
      ['Bibi', 'k1'],
      ['Semua', null],
    ])
  })

  it('a kos a member is tied to cannot be deleted (ON DELETE RESTRICT: access must never widen)', async () => {
    const repo = await twoOrgs()
    await repo.setMemberProperty('org-1', 'bibi', 'k1')
    await expect(repo.remove('properties', 'k1')).rejects.toThrow(KOS_HELD_BY_MEMBER_MESSAGE)
    await repo.setMemberProperty('org-1', 'bibi', null)
    // a waiting code holds it too; a used one does not, and lets go of it
    await repo.createInvitation('org-1', 'staff', null, { inputOnly: false, canCorrect: false, propertyId: 'k1' })
    await expect(repo.remove('properties', 'k1')).rejects.toThrow(KOS_HELD_BY_MEMBER_MESSAGE)
    const [code] = await repo.list('invitations')
    await repo.update('invitations', code.id, { accepted_at: new Date().toISOString() })
    await repo.remove('properties', 'k1')
    expect(await repo.get('properties', 'k1')).toBeNull()
    expect((await repo.get('invitations', code.id))?.property_id).toBeNull()
  })
})

describe('LocalRepo.reviseCheckout (mirrors public.revise_checkout)', () => {
  const stay = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    org_id: 'o1',
    property_id: 'P1',
    room_id: 'R1',
    tenant_id: 'T1',
    period_type: 'monthly' as const,
    price_per_period: 1_500_000,
    deposit_amount: 0,
    start_date: '2026-09-01',
    end_date: '2026-09-19',
    status: 'ended' as const,
    checkout_date: '2026-09-20',
    notes: null,
    ...over,
  })
  async function seed(over: Record<string, unknown> = {}) {
    const repo = new LocalRepo(emptyLocalDb(), { today: () => '2026-10-23' })
    await repo.insert('leases', stay('L1', over))
    const bill = (id: string, start: string, end: string, status: 'paid' | 'void') =>
      repo.insert('invoices', {
        id,
        org_id: 'o1',
        property_id: 'P1',
        lease_id: 'L1',
        invoice_number: id,
        period_type: null,
        period_start: start,
        period_end: end,
        quantity: 1,
        base_amount: 1_500_000,
        addons_amount: 0,
        extra_amount: 0,
        discount_amount: 0,
        total_amount: 1_500_000,
        due_date: start,
        status,
        notes: null,
      })
    await bill('SEP', '2026-09-01', '2026-09-30', 'paid')
    await bill('OCT', '2026-10-01', '2026-10-31', 'void')
    const lease = async () => (await repo.get('leases', 'L1'))!
    return { repo, lease }
  }

  it('an earlier day: check-out, last night and a note change; no invoice or payment does', async () => {
    const { repo, lease } = await seed({ notes: 'Lantai bawah ' })
    const invoices = await repo.list('invoices')
    await repo.reviseCheckout('L1', '2026-09-20', '2026-09-18')
    expect(await lease()).toMatchObject({
      status: 'ended',
      checkout_date: '2026-09-18',
      end_date: '2026-09-17',
      notes: 'Lantai bawah\nTanggal check-out dikoreksi dari 20 Sep 2026 ke 18 Sep 2026 (23 Okt 2026)',
    })
    expect(await repo.list('invoices')).toEqual(invoices)
    expect(await repo.list('payments')).toEqual([])
  })

  it('a later day: the last night follows up to the last billed night of the standing rent invoices', async () => {
    const { repo, lease } = await seed()
    await repo.reviseCheckout('L1', '2026-09-20', '2026-09-25')
    expect(await lease()).toMatchObject({ checkout_date: '2026-09-25', end_date: '2026-09-24' })
    // past the billed nights: the void October bill does not count
    await repo.reviseCheckout('L1', '2026-09-25', '2026-10-10')
    expect(await lease()).toMatchObject({ checkout_date: '2026-10-10', end_date: '2026-09-30' })
  })

  it('never to a day that has not come, unless the saved one is later still', async () => {
    const { repo, lease } = await seed()
    const before = await lease()
    // today is 23 Okt
    await expect(repo.reviseCheckout('L1', '2026-09-20', '2026-10-24')).rejects.toThrow(REVISE_CHECKOUT_FUTURE_MESSAGE)
    expect(await lease()).toEqual(before)
    await repo.reviseCheckout('L1', '2026-09-20', '2026-10-23')
    const ahead = await seed({ checkout_date: '2026-10-27' })
    await ahead.repo.reviseCheckout('L1', '2026-10-27', '2026-10-25')
    expect(await ahead.lease()).toMatchObject({ checkout_date: '2026-10-25' })
  })

  it('the start day keeps the last night on the start date', async () => {
    const { repo, lease } = await seed()
    await repo.reviseCheckout('L1', '2026-09-20', '2026-09-01')
    expect(await lease()).toMatchObject({ checkout_date: '2026-09-01', end_date: '2026-09-01' })
  })

  it('refuses with nothing written', async () => {
    const { repo, lease } = await seed()
    const before = await lease()
    await expect(repo.reviseCheckout('nope', '2026-09-20', '2026-09-18')).rejects.toThrow('Sewa tidak ditemukan.')
    await expect(repo.reviseCheckout('L1', '2026-09-20', '2026-09-18', 'other-org')).rejects.toThrow('Sewa tidak ditemukan.')
    await expect(repo.reviseCheckout('L1', '2026-09-20', '')).rejects.toThrow(REVISE_CHECKOUT_INCOMPLETE_MESSAGE)
    await expect(repo.reviseCheckout('L1', '2026-09-19', '2026-09-18')).rejects.toBeInstanceOf(StaleWriteError)
    await expect(repo.reviseCheckout('L1', '2026-09-20', '2026-09-20')).rejects.toThrow(REVISE_CHECKOUT_SAME_DATE_MESSAGE)
    await expect(repo.reviseCheckout('L1', '2026-09-20', '2026-08-31')).rejects.toThrow(REVISE_CHECKOUT_BEFORE_START_MESSAGE)
    expect(await lease()).toEqual(before)

    const active = await seed({ status: 'active', checkout_date: null })
    await expect(active.repo.reviseCheckout('L1', '2026-09-20', '2026-09-18')).rejects.toThrow(REVISE_CHECKOUT_NOT_ENDED_MESSAGE)
  })

  it.each<[string, Record<string, unknown>, boolean]>([
    ['a running stay from the 22nd', { start_date: '2026-09-22', end_date: '2026-10-21', status: 'active', checkout_date: null }, true],
    ['a past stay that ended', { start_date: '2026-09-22', end_date: '2026-09-23', checkout_date: '2026-09-24' }, true],
    // it starts on the night after the new stay's last one
    ['a stay from the new check-out day', { start_date: '2026-09-25', end_date: '2026-10-24', status: 'active', checkout_date: null }, false],
    ['a cancelled booking', { start_date: '2026-09-22', end_date: '2026-10-21', status: 'cancelled', checkout_date: null }, false],
    ['another room', { room_id: 'R2', start_date: '2026-09-22', end_date: '2026-10-21', status: 'active', checkout_date: null }, false],
    // it left on the 20th, the day the corrected stay was said to leave: none of the added nights is its
    ['the stay before', { start_date: '2026-08-01', end_date: '2026-09-19', checkout_date: '2026-09-20' }, false],
  ])('a later day against %s', async (_name, other, refused) => {
    const { repo, lease } = await seed()
    // inserted as history first, then given its state (the double-booking guard is not what is tested here)
    await repo.insert('leases', stay('L2', { tenant_id: 'T2', ...other }))
    const revise = repo.reviseCheckout('L1', '2026-09-20', '2026-09-25')
    if (refused) {
      await expect(revise).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
      expect((await lease()).checkout_date).toBe('2026-09-20')
    } else {
      await revise
      expect((await lease()).checkout_date).toBe('2026-09-25')
    }
  })
})

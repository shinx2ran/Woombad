import { describe, expect, it } from 'vitest'
import type { MemberRole } from '../../../types/db'
import { CAN_CORRECT_HELP, INPUT_ONLY_HELP, ROLE_OPTION, canChangeRole, canRemoveMember, canSetCanCorrect, canSetInputOnly, canSetMemberProperty, invitationAccessText, isInvitationExpired } from './permissions'

const m = (user_id: string, role: MemberRole) => ({ user_id, role })

describe('canChangeRole', () => {
  const owner = m('me', 'owner')
  const admin = m('a', 'admin')
  const staff = m('s', 'staff')

  it('is for owners only', () => {
    const members = [owner, admin, staff]
    expect(canChangeRole('owner', admin, 'me', members)).toBe(true)
    expect(canChangeRole('owner', staff, 'me', members)).toBe(true)
    expect(canChangeRole('admin', staff, 'a', members)).toBe(false)
    expect(canChangeRole('staff', admin, 's', members)).toBe(false)
  })

  it('hides it for yourself while you are the only owner', () => {
    expect(canChangeRole('owner', owner, 'me', [owner, admin])).toBe(false)
    expect(canChangeRole('owner', owner, 'me', [owner, m('o2', 'owner')])).toBe(true)
  })
})

describe('canRemoveMember', () => {
  it('never offers removing yourself', () => {
    expect(canRemoveMember('owner', m('me', 'owner'), 'me')).toBe(false)
    expect(canRemoveMember('admin', m('me', 'admin'), 'me')).toBe(false)
  })

  it('lets owners remove anyone else and admins only staff', () => {
    expect(canRemoveMember('owner', m('o2', 'owner'), 'me')).toBe(true)
    expect(canRemoveMember('owner', m('a', 'admin'), 'me')).toBe(true)
    expect(canRemoveMember('admin', m('s', 'staff'), 'me')).toBe(true)
    expect(canRemoveMember('admin', m('a', 'admin'), 'me')).toBe(false)
    expect(canRemoveMember('admin', m('o', 'owner'), 'me')).toBe(false)
    expect(canRemoveMember('staff', m('s2', 'staff'), 'me')).toBe(false)
  })
})

describe('canSetInputOnly', () => {
  it('is for owners and admins, on staff only, never on yourself', () => {
    expect(canSetInputOnly('owner', m('s', 'staff'), 'me')).toBe(true)
    expect(canSetInputOnly('admin', m('s', 'staff'), 'me')).toBe(true)
    expect(canSetInputOnly('staff', m('s2', 'staff'), 'me')).toBe(false)
    expect(canSetInputOnly('owner', m('a', 'admin'), 'me')).toBe(false)
    expect(canSetInputOnly('admin', m('o', 'owner'), 'me')).toBe(false)
    expect(canSetInputOnly('admin', m('me', 'staff'), 'me')).toBe(false)
  })
})

describe('canSetCanCorrect', () => {
  it('owners and admins flag staff members, never themselves, admins or owners', () => {
    expect(canSetCanCorrect('owner', m('s', 'staff'), 'me')).toBe(true)
    expect(canSetCanCorrect('admin', m('s', 'staff'), 'me')).toBe(true)
    expect(canSetCanCorrect('staff', m('s2', 'staff'), 'me')).toBe(false)
    expect(canSetCanCorrect('owner', m('a', 'admin'), 'me')).toBe(false)
    expect(canSetCanCorrect('admin', m('me', 'staff'), 'me')).toBe(false)
  })

  it('the staff role says saved prices are fixed unless the owner allows a correction', () => {
    expect(ROLE_OPTION.staff.description).toContain('Harga yang sudah disimpan tidak bisa diubah, kecuali pemilik mengizinkan koreksi.')
  })
})

describe('canSetMemberProperty (SPEC 7.41)', () => {
  it('owners and admins tie staff members to a kos, never themselves, admins or owners', () => {
    expect(canSetMemberProperty('owner', m('s', 'staff'), 'me')).toBe(true)
    expect(canSetMemberProperty('admin', m('s', 'staff'), 'me')).toBe(true)
    expect(canSetMemberProperty('staff', m('s2', 'staff'), 'me')).toBe(false)
    expect(canSetMemberProperty('owner', m('a', 'admin'), 'me')).toBe(false)
    expect(canSetMemberProperty('admin', m('me', 'staff'), 'me')).toBe(false)
  })

  it('names the kos of a code after its other choices, and nothing without a known kos', () => {
    expect(invitationAccessText({ inputOnly: true }, 'Kos Melati')).toBe(' · Hanya input · Kos Melati')
    expect(invitationAccessText({}, 'Kos Melati')).toBe(' · Kos Melati')
    expect(invitationAccessText({}, undefined)).toBe('')
    expect(invitationAccessText({}, null)).toBe('')
  })
})

describe('isInvitationExpired', () => {
  const now = new Date('2026-10-12T10:00:00Z')
  it('compares the expiry timestamp with now', () => {
    expect(isInvitationExpired({ expires_at: '2026-10-19T10:00:00Z' }, now)).toBe(false)
    expect(isInvitationExpired({ expires_at: '2026-10-12T10:00:00Z' }, now)).toBe(true)
    expect(isInvitationExpired({ expires_at: '2026-10-05T10:00:00+00:00' }, now)).toBe(true)
  })
})

// the owner grants the two switches by these words (SPEC 7.37, 7.38)
describe('the help of the two switches', () => {
  it('"Boleh koreksi" names money received and cancelling a check-in too', () => {
    expect(CAN_CORRECT_HELP).toMatch(/uang yang sudah tercatat diterima \(hanya selama sewanya masih berjalan\)/)
    expect(CAN_CORRECT_HELP).toMatch(/membatalkan check-in yang salah \(paling lama 7 hari\)/)
  })

  it('"Hanya input" names everything such a member records', () => {
    for (const word of ['tempel pesan', 'check-in', 'check-out', 'pembayaran', 'perpanjang', 'biaya tambahan', 'daftar tunggu', 'pengeluaran']) {
      expect(INPUT_ONLY_HELP).toContain(word)
    }
  })
})

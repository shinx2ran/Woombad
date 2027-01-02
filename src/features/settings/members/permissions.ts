import type { MemberRole } from '../../../types/db'

/**
 * Which member actions to offer. These mirror the database functions (set_member_role, remove_member,
 * set_member_input_only, set_member_can_correct, set_member_property), which enforce the same rules; the UI only hides what would
 * be refused anyway.
 */
export interface MemberLike {
  user_id: string
  role: MemberRole
}

export function ownerCount(members: readonly MemberLike[]): number {
  return members.filter((m) => m.role === 'owner').length
}

/** Owners change roles. The last owner cannot change their own role (the organisation would have no owner). */
export function canChangeRole(myRole: MemberRole, target: MemberLike, selfId: string, members: readonly MemberLike[]): boolean {
  if (myRole !== 'owner') return false
  if (target.user_id === selfId) return ownerCount(members) > 1
  return true
}

/** Never yourself; owners remove anyone else, admins remove staff only. */
export function canRemoveMember(myRole: MemberRole, target: MemberLike, selfId: string): boolean {
  if (target.user_id === selfId) return false
  if (myRole === 'owner') return true
  return myRole === 'admin' && target.role === 'staff'
}

/** Owners and admins limit staff members to recording ("Hanya input"); never themselves. */
export function canSetInputOnly(myRole: MemberRole, target: MemberLike, selfId: string): boolean {
  if (target.user_id === selfId || target.role !== 'staff') return false
  return myRole === 'owner' || myRole === 'admin'
}

/** Owners and admins let staff members correct saved prices and dates; never themselves. */
export function canSetCanCorrect(myRole: MemberRole, target: MemberLike, selfId: string): boolean {
  return canSetInputOnly(myRole, target, selfId)
}

/** Owners and admins tie a staff member to one kos (SPEC 7.41); never themselves. */
export function canSetMemberProperty(myRole: MemberRole, target: MemberLike, selfId: string): boolean {
  return canSetInputOnly(myRole, target, selfId)
}

export const ONE_KOS_LABEL = 'Kos'
export const ALL_KOS_LABEL = 'Semua kos'
export const ONE_KOS_HELP = 'Hanya melihat dan mencatat untuk kos ini.'

export const CAN_CORRECT_LABEL = 'Boleh koreksi harga & tanggal'
export const CAN_CORRECT_HELP =
  'Boleh membetulkan harga, deposit, tanggal masuk dan tanggal keluar yang sudah tersimpan. Juga uang yang sudah tercatat diterima (hanya selama sewanya masih berjalan), dan membatalkan check-in yang salah (paling lama 7 hari). Setiap koreksi tercatat di Riwayat perubahan dan di Cek uang.'

/**
 * " · Hanya input · Boleh koreksi harga & tanggal · Kos Melati" after the role of a staff code; '' when it carries none.
 * `kosName` is the name of the code's one kos; nothing is shown for a code for all kos or an id that is not known.
 */
export function invitationAccessText(access: { inputOnly?: boolean; canCorrect?: boolean }, kosName?: string | null): string {
  return [access.inputOnly && INPUT_ONLY_LABEL, access.canCorrect && CAN_CORRECT_LABEL, kosName].filter(Boolean).map((t) => ` · ${t}`).join('')
}

export const INPUT_ONLY_LABEL = 'Hanya input'
export const INPUT_ONLY_HELP =
  'Hanya bisa mencatat: tempel pesan, check-in, check-out, pembayaran, perpanjang, biaya tambahan, daftar tunggu, pengeluaran. Tidak melihat laporan dan pengaturan kos.'

export function isInvitationExpired(inv: { expires_at: string }, now: Date = new Date()): boolean {
  return new Date(inv.expires_at).getTime() <= now.getTime()
}

/** Short role names and what each role can do (SPEC 6.2), for pickers and the help text. */
export const ROLE_OPTION: Record<MemberRole, { title: string; description: string }> = {
  owner: {
    title: 'Pemilik – akses penuh + atur peran',
    description: 'Seperti Admin, plus mengatur peran semua anggota (termasuk peran Anda).',
  },
  admin: {
    title: 'Admin – akses penuh',
    description: 'Ubah harga & rekening, ubah/hapus pembayaran, lihat laporan & riwayat. Cocok untuk pasangan.',
  },
  staff: {
    title: 'Staf – catat transaksi',
    description:
      'Catat check-in, pembayaran, dan pengeluaran. Harga yang sudah disimpan tidak bisa diubah, kecuali pemilik mengizinkan koreksi. Tidak bisa ubah rekening atau lihat laporan. Bisa dibatasi "Hanya input".',
  },
}

/** Shown where an invitation's "Untuk siapa?" was left empty. */
export const NO_LABEL = '(tanpa keterangan)'

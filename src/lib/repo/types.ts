import type { Insert, OrgInsert, OrgTableName, Row, TableName, Update } from '../../types/db'
import type { MemberRole, Payment } from '../../types/db'
import { addDaysISO } from '../../domain/period'
import { toDateISO } from '../format'

export type RepoMode = 'supabase' | 'local'

/** Equality filter; an array value means "IN (...)". */
export type Where<T> = { [K in keyof T]?: T[K] | NonNullable<T[K]>[] }

export interface ListOptions<T> {
  where?: Where<T>
  /** column >= value (inclusive) */
  gte?: { [K in keyof T]?: T[K] }
  /** column <= value (inclusive) */
  lte?: { [K in keyof T]?: T[K] }
  orderBy?: { column: keyof T & string; ascending?: boolean }
  limit?: number
}

/** ktp = tenant ID photos, receipts = expense receipts, logos = the kos logo shown on invoices (1 MB, image only) */
export type StorageBucket = 'ktp' | 'receipts' | 'logos'

/** Thrown by ensureMembership when the signed-in account belongs to no organisation yet. */
export class NotMemberError extends Error {
  readonly code = 'NOT_MEMBER'
  constructor(message = 'Akun ini belum menjadi anggota. Masukkan kode dari pemilik kos.') {
    super(message)
    this.name = 'NotMemberError'
  }
}

/** A write that reached no row: the row is gone, or row-level security hides it from this member. */
export const UPDATE_DENIED_MESSAGE = 'Data tidak ditemukan atau Anda tidak memiliki izin untuk mengubahnya.'
export const DELETE_DENIED_MESSAGE = 'Data tidak ditemukan atau Anda tidak memiliki izin untuk menghapusnya.'
/** ON DELETE RESTRICT: another row still points at the one being deleted. */
export const IN_USE_MESSAGE = 'Data ini masih dipakai oleh data lain (mis. sewa/tagihan/pembayaran) dan tidak dapat dihapus.'
/** The same for a kos that only a limited staff member or a waiting invitation code still holds (SPEC 7.41). */
export const KOS_HELD_BY_MEMBER_MESSAGE =
  'Kos ini tidak dapat dihapus: masih ada staf atau kode undangan yang dibatasi ke kos ini. Ganti kos staf itu atau hapus kodenya dulu di Pengaturan, bagian Anggota.'
/**
 * Same text as the leases_overlap_guard trigger in supabase/schema.sql (SQLSTATE WB003, SPEC 7.7): a new booking or an
 * extension would take a future night another lease of the room already holds.
 */
export const LEASE_OVERLAP_MESSAGE = 'Kamar sudah terisi atau dipesan pada tanggal itu.'
/** Same text as the invoices_void_guard trigger in supabase/schema.sql. */
export const VOID_PAID_INVOICE_MESSAGE = 'Tagihan yang sudah ada pembayarannya tidak dapat dibatalkan.'

/**
 * A guarded write found its rows changed since the screen read them (SQLSTATE WB002 from redate_lease; the same check
 * in LocalRepo). Nothing was written; callers show their "data changed on another device" message and reload.
 */
export class StaleWriteError extends Error {
  readonly code = 'STALE'
  constructor(message = 'Data ini baru saja diubah dari perangkat lain. Muat ulang lalu coba lagi.') {
    super(message)
    this.name = 'StaleWriteError'
  }
}

// Ubah tanggal mulai sewa (SPEC 7.6): the same texts as public.redate_lease in supabase/schema.sql.
export const REDATE_STAFF_MESSAGE = 'Hanya pemilik/admin yang dapat mengubah tanggal mulai sewa.'
export const REDATE_INACTIVE_MESSAGE = 'Sewa yang sudah selesai atau dibatalkan tidak bisa diubah tanggal mulainya.'
export const REDATE_SAME_DATE_MESSAGE = 'Tanggal mulai sama dengan sebelumnya.'
export const REDATE_NOT_FOUND_MESSAGE = 'Sewa tidak ditemukan.'
export const REDATE_INCOMPLETE_MESSAGE = 'Data perubahan tanggal tidak lengkap.'
export const REDATE_END_BEFORE_START_MESSAGE = 'Tanggal akhir sewa tidak boleh sebelum tanggal mulai.'
export const REDATE_BAD_PERIOD_MESSAGE = 'Periode tagihan tidak valid: tanggal akhir sebelum tanggal mulai.'
export const REDATE_OVERLAP_MESSAGE = 'Jadwal bentrok dengan sewa lain di kamar yang sama.'
/** PGRST202: the app was published before supabase/schema.sql (with redate_lease) was re-run on the project. */
export const REDATE_NOT_DEPLOYED_MESSAGE = 'Fitur ini belum aktif di server. Minta operator memperbarui database.'

// Ubah tanggal check-out (a correction of an ended lease): the same texts as public.revise_checkout in supabase/schema.sql.
export const REVISE_CHECKOUT_INCOMPLETE_MESSAGE = 'Data perubahan tanggal tidak lengkap.'
export const REVISE_CHECKOUT_NOT_ENDED_MESSAGE = 'Hanya sewa yang sudah check-out yang bisa diubah tanggal check-out-nya.'
export const REVISE_CHECKOUT_STALE_MESSAGE = 'Tanggal check-out sewa ini baru saja diubah dari perangkat lain. Periksa data terbaru di layar, lalu coba lagi.'
export const REVISE_CHECKOUT_SAME_DATE_MESSAGE = 'Tanggal check-out sama dengan sebelumnya.'
export const REVISE_CHECKOUT_BEFORE_START_MESSAGE = 'Tanggal check-out tidak boleh sebelum tanggal mulai sewa.'
export const REVISE_CHECKOUT_FUTURE_MESSAGE = 'Tanggal check-out tidak boleh setelah hari ini: penyewanya sudah keluar.'

// Batalkan check-in yang salah input: the same texts as public.cancel_mistaken_checkin in supabase/schema.sql.
export const CANCEL_CHECKIN_STAFF_MESSAGE = 'Hanya pemilik/admin yang dapat membatalkan check-in.'
export const CANCEL_CHECKIN_INCOMPLETE_MESSAGE = 'Data pembatalan check-in tidak lengkap.'
export const CANCEL_CHECKIN_NOT_ACTIVE_MESSAGE = 'Sewa ini sudah selesai atau sudah dibatalkan.'
/** staff with can_correct: a check-in that started, or was entered, longer ago than this is the owner's (v_max_days) */
export const CANCEL_CHECKIN_MAX_DAYS = 7
/** the line public.cancel_mistaken_checkin writes in the stay's notes (before the day): tells it from an owner's cancel */
export const CANCEL_CHECKIN_NOTE = 'Check-in dibatalkan karena salah input'
export const CANCEL_CHECKIN_TOO_OLD_MESSAGE = `Check-in ini sudah lebih dari ${CANCEL_CHECKIN_MAX_DAYS} hari yang lalu. Minta pemilik/admin yang membatalkannya.`
export const CANCEL_CHECKIN_STALE_MESSAGE = 'Tanggal masuk sewa ini baru saja diubah dari perangkat lain. Periksa data terbaru di layar, lalu coba lagi.'

// Who is no owner/admin: the same texts as leases_terms_guard and payments_correction_guard in supabase/schema.sql.
export const LEASE_CANCELLED_STAFF_MESSAGE = 'Sewa ini sudah dibatalkan. Hanya pemilik/admin yang dapat mengubahnya lagi.'
/** cancelling takes what the stay still owes out of the figures: cancelMistakenCheckin is the only way for staff */
export const LEASE_CANCEL_STAFF_MESSAGE = 'Hanya pemilik/admin yang dapat membatalkan sewa.'
/** an ended stay is reopened by nobody but owner/admin: its payments could be changed, or the stay cancelled (SPEC 7.37.2) */
export const LEASE_REOPEN_STAFF_MESSAGE = 'Hanya pemilik/admin yang dapat membuka kembali atau membatalkan sewa yang sudah selesai.'
export const LEASE_END_AFTER_CHECKOUT_MESSAGE = 'Tanggal akhir sewa tidak boleh sesudah tanggal check-out.'
export const LEASE_ENTRY_DAY_STAFF_MESSAGE = 'Hanya pemilik/admin yang dapat mengubah tanggal pencatatan sewa.'
/** a payment's day is not moved back to more than this many days before the day it was entered (v_max_days) */
export const PAYMENT_DATE_MAX_DAYS_BEFORE_ENTRY = 180
export const PAYMENT_DATE_TOO_OLD_MESSAGE = 'Tanggal bayar terlalu lama sebelum hari pembayaran ini dicatat. Periksa tahunnya.'

export function paymentDateTooOld(payment: Pick<Payment, 'paid_at' | 'created_at'>, paidAt: string): boolean {
  return paidAt < payment.paid_at && paidAt < addDaysISO(toDateISO(new Date(payment.created_at)), -PAYMENT_DATE_MAX_DAYS_BEFORE_ENTRY)
}

/** beside the date of a payment being entered: nothing was "dicatat" yet */
export const NEW_PAYMENT_DATE_TOO_OLD_MESSAGE = 'Tanggal bayar terlalu lama yang lalu. Periksa bulan dan tahunnya.'

/** the same limit for a payment being entered today: the forms of a "Hanya input" member, and payments_proof_insert for her */
export function newPaymentDateTooOld(paidAt: string, today: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(paidAt) && paidAt < addDaysISO(today, -PAYMENT_DATE_MAX_DAYS_BEFORE_ENTRY)
}

/** money received is dated at most one day after today by who is no owner/admin (payments_proof_insert); forms refuse any later day */
export const PAYMENT_DATE_FUTURE_MESSAGE = 'Tanggal bayar tidak boleh setelah hari ini.'

// A new record of who is no owner/admin: the same texts as payments_proof_insert, expenses_entry_time, invoices_insert_guard
// and leases_terms_guard in supabase/schema.sql.
/** "Hanya input": money received is cash or a transfer */
export const PAYMENT_METHOD_OTHER_NEW_MESSAGE = 'Hanya pemilik/admin yang dapat mencatat pembayaran dengan cara lain. Pilih tunai, transfer, atau QRIS.'
/** "Hanya input": a deduction goes no further than the deposit still held (depositBalance) */
export const DEDUCTION_TOO_HIGH_MESSAGE = 'Potongan jaminan melebihi uang jaminan yang dipegang.'
/** a payment belongs to the stay whose bill it pays */
export const PAYMENT_OTHER_STAY_MESSAGE = 'Pembayaran ini bukan untuk tagihan sewa tersebut. Muat ulang, lalu coba lagi.'
/** a deposit received is not corrected to less than what was deducted and given back (payments_correction_guard) */
export const DEPOSIT_BELOW_USED_MESSAGE = 'Uang jaminan yang sudah dipakai atau dikembalikan lebih besar dari jumlah ini.'
/** "Hanya input": money given back to a tenant is no more than what was received for that stay */
export const DEPOSIT_REFUND_TOO_HIGH_MESSAGE = 'Pengembalian jaminan melebihi uang jaminan yang dipegang.'
export const RENT_REFUND_TOO_HIGH_MESSAGE = 'Pengembalian sewa melebihi uang sewa yang diterima.'
export const REFUND_TOO_FAR_MESSAGE = 'Tanggal pengembalian paling lama 7 hari dari sekarang. Periksa tanggalnya.'
/** a bill of Rp 0 reads as paid: the nights would be paid without money */
export const INVOICE_ZERO_MESSAGE = 'Hanya pemilik/admin yang dapat membuat total tagihan menjadi Rp 0.'
export const CHECKOUT_DATE_REQUIRED_MESSAGE = 'Tanggal check-out wajib diisi.'
export const EXPENSE_DATE_FUTURE_MESSAGE = 'Tanggal pengeluaran tidak boleh setelah hari ini.'
export const EXPENSE_DATE_TOO_OLD_MESSAGE = 'Tanggal pengeluaran terlalu lama yang lalu. Periksa bulan dan tahunnya.'
export const INVOICE_CANCELLED_STAY_MESSAGE = 'Sewa ini sudah dibatalkan. Hanya pemilik/admin yang dapat menambah tagihannya.'
/** "Hanya input": a check-out ends the stay at once, so its day is at most this far ahead (v_max_ahead) */
export const CHECKOUT_MAX_DAYS_AHEAD = 7
export const CHECKOUT_TOO_FAR_MESSAGE = `Tanggal check-out paling lama ${CHECKOUT_MAX_DAYS_AHEAD} hari dari sekarang. Periksa tanggalnya, atau catat check-out saat penyewa keluar.`

export function checkoutTooFar(checkoutDate: string, today: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(checkoutDate) && checkoutDate > addDaysISO(today, CHECKOUT_MAX_DAYS_AHEAD)
}

/** 40P01: the database stopped one of two writes that waited for each other; that one is not saved */
export const DEADLOCK_MESSAGE = 'Ada perangkat lain yang sedang menyimpan data yang sama. Belum tersimpan, coba sekali lagi.'

/** the payments of a stay that ended or was cancelled are the owner's to change (payments_correction_guard, SPEC 7.37.2) */
export const PAYMENT_STAY_OVER_MESSAGE = 'Penyewa ini sudah check-out atau sewanya dibatalkan. Hanya pemilik/admin yang dapat mengubah pembayarannya.'

/** What public.cancel_mistaken_checkin answers: the money already recorded is kept, never deleted. */
export interface CancelCheckinResult {
  payments_kept: number
  amount_kept: number
  invoices_voided: number
}

/**
 * Rencana keluar (SPEC 7.8): the check constraint leases_planned_checkout_check (planned_checkout_date null or after
 * start_date). A start-date correction never moves the planned check-out, so one that would reach it is refused too.
 */
export const PLANNED_CHECKOUT_BEFORE_START_MESSAGE = 'Rencana keluar harus sesudah tanggal mulai sewa. Ubah atau batalkan rencana keluar dulu.'

/** Biaya tambahan (SPEC 7.31): PGRST204 / 42703 naming invoices.invoice_type: the app went out before schema.sql was re-run. */
export const CHARGE_NOT_DEPLOYED_MESSAGE = 'Biaya tambahan belum bisa disimpan: database server belum diperbarui. Minta operator memperbaruinya.'

/** SPEC 7.31: invoices_charge_shape_check / invoices_invoice_type_check (a charge is an amount above 0 on one day, no rent). */
export const CHARGE_SHAPE_MESSAGE = 'Biaya tambahan harus lebih dari Rp 0 dan tanpa harga sewa; batalkan tagihannya bila tidak jadi ditagih.'

/**
 * Nomor kendaraan (SPEC 7.11): PGRST204 / 42703 naming leases.vehicle_plate, i.e. the app went out before schema.sql was
 * re-run (or before PostgREST reloaded its schema). Check-in cepat and Sewa baru send the column only with a plate, so
 * saving without one still works on such a server.
 */
export const VEHICLE_PLATE_NOT_DEPLOYED_MESSAGE = 'No. kendaraan belum bisa disimpan: database server belum diperbarui. Minta operator memperbaruinya; check-in tanpa no. kendaraan tetap bisa disimpan.'

/** Kredit Claude (SPEC 7.17): PGRST204 / 42703 naming organizations.claude_credit_*: the app went out before schema.sql was re-run. */
export const SCAN_CREDIT_NOT_DEPLOYED_MESSAGE = 'Pengaturan kredit Claude belum bisa disimpan: database server belum diperbarui. Minta operator memperbaruinya.'

/** Scan KTP (SPEC 7.19): PGRST204 / 42703 naming organizations.ktp_scan_engine: the app went out before schema.sql was re-run. */
export const KTP_SCAN_ENGINE_NOT_DEPLOYED_MESSAGE = 'Pilihan pembaca Scan KTP belum bisa disimpan: database server belum diperbarui. Minta operator memperbaruinya.'

/** New dates of one invoice in a lease start correction. */
export interface RedateInvoiceDates {
  id: string
  period_start: string
  period_end: string
  due_date: string
}

/** One atomic lease start correction (SPEC 7.6): the lease and every one of its invoices, or nothing. */
export interface RedateLeaseInput {
  leaseId: string
  /** the start date the plan was computed from; refused with StaleWriteError when it is no longer the stored one */
  expectedStart: string
  newStart: string
  /** new end_date (last night, SPEC 7.3) */
  newEnd: string
  /** new dates of EVERY invoice of the lease, void ones too; a missing or extra id is refused with StaleWriteError */
  invoices: RedateInvoiceDates[]
  /** one line appended to leases.notes in the same write; null leaves the notes alone */
  note: string | null
}

/** What a staff invitation code gives the member on joining (nothing for an admin code). */
export interface InvitationAccess {
  inputOnly: boolean
  canCorrect: boolean
  /** "Staf untuk satu kos" (SPEC 7.41): the only kos the member will see; null or absent = all kos */
  propertyId?: string | null
}

export interface CreatedInvitation {
  /** plain code, formatted 'ABCD-EFGH'; shown once, the database keeps only a hash */
  code: string
  expiresAt: string
}

/** Invitation/setup codes: uppercase, no separators, no look-alike characters (no 0/O/1/I/L). */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function formatCode(normalized: string): string {
  return normalized.length === 8 ? `${normalized.slice(0, 4)}-${normalized.slice(4)}` : normalized
}

/**
 * Minimal, table-generic persistence API. Both the Supabase adapter and the local (browser)
 * adapter implement this. All aggregation is done client-side in `src/domain` with pure functions,
 * which keeps both adapters tiny and the business logic testable.
 */
export interface Repo {
  readonly mode: RepoMode
  list<T extends TableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[]>
  get<T extends TableName>(table: T, id: string): Promise<Row<T> | null>
  insert<T extends TableName>(table: T, row: Insert<T>): Promise<Row<T>>
  insertMany<T extends TableName>(table: T, rows: Insert<T>[]): Promise<Row<T>[]>
  /** `orgId`, when given, additionally scopes the write to that organisation (defence in depth). */
  update<T extends TableName>(table: T, id: string, patch: Update<T>, orgId?: string): Promise<Row<T>>
  remove<T extends TableName>(table: T, id: string, orgId?: string): Promise<void>

  /**
   * Resolve the signed-in user's organisation server-side (existing membership only; the owner is
   * listed first). Throws NotMemberError when the account belongs to no organisation: the UI then asks
   * for a code (joinWithCode). Never creates organisations and never matches invitations by email.
   */
  ensureMembership(user: { id: string; email: string | null }): Promise<string>

  /**
   * Join with a code: an invitation code (one-time, 7 days) or, while no organisation exists yet, the
   * owner setup code configured on the server. Returns the organisation id. Errors are Indonesian.
   */
  joinWithCode(code: string): Promise<string>

  /** Upload a file; returns the storage path to persist on the row. Local mode returns null (not stored). */
  uploadFile(bucket: StorageBucket, path: string, file: Blob, contentType?: string): Promise<string | null>
  /** Resolve a storage path to a viewable URL (signed, short-lived in Supabase mode). */
  getFileUrl(bucket: StorageBucket, path: string | null | undefined): Promise<string | null>
  removeFile(bucket: StorageBucket, path: string): Promise<void>

  /** Offline queue only (OfflineRepo): see Outbox.settleUpload. A repo without a queue has nothing waiting. */
  settleUpload?(path: string): Promise<'queued' | 'clear'>

  /**
   * Admin only. Creates a one-time invitation code for the role; `label` says who it is for. `access` (staff only) is
   * what the member is given on joining: "Hanya input", "Boleh koreksi harga & tanggal" and the one kos (SPEC 7.41).
   */
  createInvitation(orgId: string, role: 'admin' | 'staff', label: string | null, access?: InvitationAccess): Promise<CreatedInvitation>
  /** Owner only. Refuses to demote the last owner. */
  setMemberRole(orgId: string, userId: string, role: MemberRole): Promise<void>
  /** Owner/admin only, staff members only, never yourself: limit a member to recording ("Hanya input"). */
  setMemberInputOnly(orgId: string, userId: string, inputOnly: boolean): Promise<void>
  /** Owner/admin only, staff members only, never yourself: let a member correct saved prices, dates and money. */
  setMemberCanCorrect(orgId: string, userId: string, value: boolean): Promise<void>
  /** Owner/admin only, staff members only, never yourself: tie a member to one kos; null = all kos again (SPEC 7.41). */
  setMemberProperty(orgId: string, userId: string, propertyId: string | null): Promise<void>
  removeMember(orgId: string, userId: string): Promise<void>

  /**
   * Ubah tanggal mulai sewa (SPEC 7.6), all or nothing: refuses a lease that is not active, a start that is no longer
   * `expectedStart` or an invoice list that is not exactly the lease's invoices (StaleWriteError), the same start, an end
   * before the start and a span that collides with another non-cancelled lease of the room. Amounts and statuses are
   * never touched. Online this is the redate_lease RPC (owner/admin only, row-level security applies).
   */
  redateLease(input: RedateLeaseInput, orgId?: string): Promise<void>

  /**
   * Correct the check-out day of an ended lease: checkout_date, end_date and a line in the notes; no invoice or payment.
   * Refuses a lease that is not ended, a check-out day that is no longer `expectedCheckout` (StaleWriteError), the same
   * day, a day before the start and a later day on which the room is taken. Online this is the revise_checkout RPC
   * (owner/admin or can_correct).
   */
  reviseCheckout(leaseId: string, expectedCheckout: string, newCheckout: string, orgId?: string): Promise<void>

  /**
   * Cancel a check-in entered by mistake (SPEC 7.38), all or nothing and online only: the active lease becomes
   * cancelled with a line in its notes, its invoices without any payment are voided, every payment stays. Refuses a
   * lease that is not active, or whose check-in day is no longer `expectedStart` (StaleWriteError). Online this is the
   * cancel_mistaken_checkin RPC (owner/admin or can_correct).
   */
  cancelMistakenCheckin(leaseId: string, expectedStart: string, orgId?: string): Promise<CancelCheckinResult>
}

/**
 * Repo bound to one organisation: fills `org_id` on insert and filters lists by it.
 * Feature modules should use this (via `useRepo()`) rather than the raw Repo.
 */
export interface OrgRepo {
  readonly mode: RepoMode
  readonly orgId: string
  list<T extends OrgTableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[]>
  get<T extends OrgTableName>(table: T, id: string): Promise<Row<T> | null>
  insert<T extends OrgTableName>(table: T, row: OrgInsert<T>): Promise<Row<T>>
  insertMany<T extends OrgTableName>(table: T, rows: OrgInsert<T>[]): Promise<Row<T>[]>
  update<T extends OrgTableName>(table: T, id: string, patch: Update<T>): Promise<Row<T>>
  remove<T extends OrgTableName>(table: T, id: string): Promise<void>
  uploadFile(bucket: StorageBucket, fileName: string, file: Blob, contentType?: string): Promise<string | null>
  getFileUrl(bucket: StorageBucket, path: string | null | undefined): Promise<string | null>
  removeFile(bucket: StorageBucket, path: string): Promise<void>
  /** see Repo.settleUpload */
  settleUpload(path: string): Promise<'queued' | 'clear'>
  createInvitation(role: 'admin' | 'staff', label: string | null, access?: InvitationAccess): Promise<CreatedInvitation>
  setMemberRole(userId: string, role: MemberRole): Promise<void>
  setMemberInputOnly(userId: string, inputOnly: boolean): Promise<void>
  setMemberCanCorrect(userId: string, value: boolean): Promise<void>
  setMemberProperty(userId: string, propertyId: string | null): Promise<void>
  removeMember(userId: string): Promise<void>
  /** see Repo.redateLease; scoped to this organisation */
  redateLease(input: RedateLeaseInput): Promise<void>
  /** see Repo.reviseCheckout; scoped to this organisation */
  reviseCheckout(leaseId: string, expectedCheckout: string, newCheckout: string): Promise<void>
  /** see Repo.cancelMistakenCheckin; scoped to this organisation */
  cancelMistakenCheckin(leaseId: string, expectedStart: string): Promise<CancelCheckinResult>
  /** underlying unscoped repo, for the rare cross-org operations (organisation switcher, etc.) */
  readonly raw: Repo
}

/** Never let a patch rewrite identity columns, whatever the caller passed at runtime. */
function stripImmutable<T extends TableName>(patch: Update<T>): Update<T> {
  const copy = { ...(patch as Record<string, unknown>) }
  delete copy.id
  delete copy.org_id
  delete copy.created_at
  delete copy.created_by
  return copy as Update<T>
}

export function bindOrg(repo: Repo, orgId: string): OrgRepo {
  const withOrg = <T extends OrgTableName>(opts?: ListOptions<Row<T>>): ListOptions<Row<T>> => ({
    ...opts,
    where: { ...(opts?.where ?? {}), org_id: orgId } as ListOptions<Row<T>>['where'],
  })
  return {
    mode: repo.mode,
    orgId,
    raw: repo,
    list: (table, opts) => repo.list(table, withOrg(opts)),
    get: async (table, id) => {
      const row = await repo.get(table, id)
      return row && row.org_id === orgId ? row : null
    },
    insert: (table, row) => repo.insert(table, { ...row, org_id: orgId } as unknown as Insert<typeof table>),
    insertMany: (table, rows) =>
      repo.insertMany(
        table,
        rows.map((r) => ({ ...r, org_id: orgId }) as unknown as Insert<typeof table>),
      ),
    update: (table, id, patch) => repo.update(table, id, stripImmutable(patch), orgId),
    remove: (table, id) => repo.remove(table, id, orgId),
    uploadFile: (bucket, fileName, file, contentType) =>
      repo.uploadFile(bucket, `${orgId}/${fileName}`, file, contentType),
    getFileUrl: (bucket, path) => repo.getFileUrl(bucket, path),
    removeFile: (bucket, path) => repo.removeFile(bucket, path),
    settleUpload: async (path) => (await repo.settleUpload?.(path)) ?? 'clear',
    createInvitation: (role, label, access) => repo.createInvitation(orgId, role, label, access),
    setMemberRole: (userId, role) => repo.setMemberRole(orgId, userId, role),
    setMemberInputOnly: (userId, inputOnly) => repo.setMemberInputOnly(orgId, userId, inputOnly),
    setMemberCanCorrect: (userId, value) => repo.setMemberCanCorrect(orgId, userId, value),
    setMemberProperty: (userId, propertyId) => repo.setMemberProperty(orgId, userId, propertyId),
    removeMember: (userId) => repo.removeMember(orgId, userId),
    redateLease: (input) => repo.redateLease(input, orgId),
    reviseCheckout: (leaseId, expectedCheckout, newCheckout) => repo.reviseCheckout(leaseId, expectedCheckout, newCheckout, orgId),
    cancelMistakenCheckin: (leaseId, expectedStart) => repo.cancelMistakenCheckin(leaseId, expectedStart, orgId),
  }
}

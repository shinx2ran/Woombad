import type { SupabaseClient } from '@supabase/supabase-js'
import type { Insert, Row, TableName, Update } from '../../types/db'
import type { CancelCheckinResult, CreatedInvitation, InvitationAccess, ListOptions, RedateLeaseInput, Repo, StorageBucket } from './types'
import {
  DELETE_DENIED_MESSAGE,
  IN_USE_MESSAGE,
  KOS_HELD_BY_MEMBER_MESSAGE,
  DEADLOCK_MESSAGE,
  LEASE_OVERLAP_MESSAGE,
  NotMemberError,
  PLANNED_CHECKOUT_BEFORE_START_MESSAGE,
  REDATE_NOT_DEPLOYED_MESSAGE,
  KTP_SCAN_ENGINE_NOT_DEPLOYED_MESSAGE,
  SCAN_CREDIT_NOT_DEPLOYED_MESSAGE,
  VEHICLE_PLATE_NOT_DEPLOYED_MESSAGE,
  CHARGE_NOT_DEPLOYED_MESSAGE,
  CHARGE_SHAPE_MESSAGE,
  StaleWriteError,
  UPDATE_DENIED_MESSAGE,
  formatCode,
  normalizeCode,
} from './types'
import type { MemberRole } from '../../types/db'
import { isAlreadyStored, isNewOnlyFile, isProofFile } from './proofFiles'
import { SLOW_SERVER_MESSAGE, SLOW_SERVER_RE } from '../networkError'

/** The parts of a PostgREST/Postgres error worth reading (Postgres puts "still referenced" in details). */
export interface DbError {
  message: string
  code?: string | null
  details?: string | null
}

/** Turn Postgres/PostgREST errors into messages a kos owner can act on. */
export function translateDbError(error: string | DbError): string {
  const { message, code, details } = typeof error === 'string' ? { message: error, code: null, details: null } : error
  if (code === '42501' || /row-level security|permission denied|42501/i.test(message)) return 'Anda tidak memiliki izin untuk tindakan ini.'
  if (/invoices_org_id_invoice_number_key|invoice_number/i.test(message) && /duplicate|unique/i.test(message)) {
    return 'Nomor tagihan sudah dipakai. Coba lagi.'
  }
  // 23503 on a delete ("update or delete on table ...", details "... is still referenced ...") = ON DELETE RESTRICT
  if ((code === '23503' || /violates foreign key constraint/i.test(message)) && /^update or delete on table|still referenced/i.test(`${message}\n${details ?? ''}`)) {
    return /(organization_members|invitations)_property_fkey/.test(message) ? KOS_HELD_BY_MEMBER_MESSAGE : IN_USE_MESSAGE
  }
  // leases_overlap_guard (SQLSTATE WB003): a double booking of a room (SPEC 7.7)
  if (code === 'WB003') return LEASE_OVERLAP_MESSAGE
  // e.g. a payment of a stay at the moment another phone cancels its check-in: the whole write was undone
  if (code === '40P01') return DEADLOCK_MESSAGE
  // Rencana keluar (SPEC 7.8): leases_planned_checkout_check; or the column is not on the server yet (PGRST204: the app
  // went out before schema.sql was re-run)
  if (/leases_planned_checkout_check/.test(message)) return PLANNED_CHECKOUT_BEFORE_START_MESSAGE
  if (/planned_checkout_date/.test(message) && (code === 'PGRST204' || /schema cache|does not exist/i.test(message))) return REDATE_NOT_DEPLOYED_MESSAGE
  // Nomor kendaraan (SPEC 7.11): the column is not on the server yet (PGRST204 from PostgREST, 42703 from Postgres)
  if (/vehicle_plate/.test(message) && (code === 'PGRST204' || /schema cache|does not exist/i.test(message))) return VEHICLE_PLATE_NOT_DEPLOYED_MESSAGE
  // Biaya tambahan (SPEC 7.31): the column is not on the server yet
  if (/invoice_type/.test(message) && (code === 'PGRST204' || /schema cache|does not exist/i.test(message))) return CHARGE_NOT_DEPLOYED_MESSAGE
  if (/invoices_charge_shape_check|invoices_invoice_type_check/.test(message)) return CHARGE_SHAPE_MESSAGE
  // Kredit Claude (SPEC 7.17): the settings columns are not on the server yet, or a value breaks their CHECK
  if (/claude_credit_/.test(message) && (code === 'PGRST204' || /schema cache|does not exist/i.test(message))) return SCAN_CREDIT_NOT_DEPLOYED_MESSAGE
  if (/organizations_claude_credit_monthly_usd_check/.test(message)) return 'Kredit per bulan tidak boleh negatif.'
  if (/organizations_claude_credit_renewal_day_check/.test(message)) return 'Tanggal pembaruan harus 1–31.'
  // Scan KTP (SPEC 7.19): the reader column is not on the server yet, or a value breaks its CHECK
  if (/ktp_scan_engine/.test(message) && (code === 'PGRST204' || /schema cache|does not exist/i.test(message))) return KTP_SCAN_ENGINE_NOT_DEPLOYED_MESSAGE
  if (/organizations_ktp_scan_engine_check/.test(message)) return 'Pembaca Scan KTP tidak dikenal.'
  // before the next line: a write given up on is a "Failed to fetch" too, but it may have arrived
  if (SLOW_SERVER_RE.test(message)) return SLOW_SERVER_MESSAGE
  if (/Failed to fetch|Load failed|NetworkError|network/i.test(message)) return 'Tidak dapat terhubung ke server. Periksa koneksi internet.'
  if (/Signups not allowed|signup.*disabled/i.test(message)) return 'Pendaftaran akun baru sedang ditutup. Minta pemilik kos membuatkan akun.'
  return message
}

/** `.single()` found no row (PGRST116): RLS filtered the write down to 0 rows, or the row is gone. */
function isNoRowError(error: DbError): boolean {
  return error.code === 'PGRST116' || /multiple \(or no\) rows|coerce the result to a single JSON object/i.test(error.message)
}

export class SupabaseRepo implements Repo {
  readonly mode = 'supabase' as const
  private readonly sb: SupabaseClient
  constructor(sb: SupabaseClient) {
    this.sb = sb
  }

  async list<T extends TableName>(table: T, opts: ListOptions<Row<T>> = {}): Promise<Row<T>[]> {
    // PostgREST caps responses (default 1000 rows); page through so yearly reports never silently truncate.
    const PAGE = 1000
    const all: Row<T>[] = []
    for (let from = 0; ; from += PAGE) {
      let q = this.sb.from(table).select('*')
      for (const [col, val] of Object.entries(opts.where ?? {})) {
        if (val === undefined) continue
        if (Array.isArray(val)) q = q.in(col, val as unknown[])
        else if (val === null) q = q.is(col, null)
        else q = q.eq(col, val as never)
      }
      for (const [col, val] of Object.entries(opts.gte ?? {})) if (val != null) q = q.gte(col, val as never)
      for (const [col, val] of Object.entries(opts.lte ?? {})) if (val != null) q = q.lte(col, val as never)
      if (opts.orderBy) q = q.order(opts.orderBy.column, { ascending: opts.orderBy.ascending ?? true })
      else q = q.order('created_at', { ascending: false })
      // stable secondary order so paging never skips/duplicates rows with equal sort keys
      q = q.order('id', { ascending: true })
      const remaining = opts.limit != null ? opts.limit - all.length : PAGE
      const size = Math.min(PAGE, remaining)
      if (size <= 0) break
      const { data, error } = await q.range(from, from + size - 1)
      if (error) throw new Error(translateDbError(error))
      const rows = (data ?? []) as unknown as Row<T>[]
      all.push(...rows)
      if (rows.length < size) break
    }
    return all
  }

  async get<T extends TableName>(table: T, id: string): Promise<Row<T> | null> {
    const { data, error } = await this.sb.from(table).select('*').eq('id', id).maybeSingle()
    if (error) throw new Error(translateDbError(error))
    return (data as unknown as Row<T>) ?? null
  }

  async insert<T extends TableName>(table: T, row: Insert<T>): Promise<Row<T>> {
    const { data, error } = await this.sb.from(table).insert(row as never).select('*').single()
    if (error) throw new Error(translateDbError(error))
    return data as unknown as Row<T>
  }

  async insertMany<T extends TableName>(table: T, rows: Insert<T>[]): Promise<Row<T>[]> {
    if (rows.length === 0) return []
    const { data, error } = await this.sb.from(table).insert(rows as never).select('*')
    if (error) throw new Error(translateDbError(error))
    return (data ?? []) as unknown as Row<T>[]
  }

  async update<T extends TableName>(table: T, id: string, patch: Update<T>, orgId?: string): Promise<Row<T>> {
    let q = this.sb.from(table).update(patch as never).eq('id', id)
    if (orgId) q = q.eq('org_id', orgId)
    const { data, error } = await q.select('*').single()
    if (error) throw new Error(isNoRowError(error) ? UPDATE_DENIED_MESSAGE : translateDbError(error))
    return data as unknown as Row<T>
  }

  async remove<T extends TableName>(table: T, id: string, orgId?: string): Promise<void> {
    let q = this.sb.from(table).delete().eq('id', id)
    if (orgId) q = q.eq('org_id', orgId)
    // A delete that RLS filters out affects 0 rows without an error: never report it as done.
    const { data, error } = await q.select('id')
    if (error) throw new Error(translateDbError(error))
    if (!data || data.length === 0) throw new Error(DELETE_DENIED_MESSAGE)
  }

  async ensureMembership(): Promise<string> {
    const { data, error } = await this.sb.rpc('ensure_membership')
    // SQLSTATE WB001 = signed in but not a member of any organisation (see supabase/schema.sql)
    if (error?.code === 'WB001') throw new NotMemberError(error.message)
    if (error) throw new Error(translateDbError(error))
    return data as string
  }

  async joinWithCode(code: string): Promise<string> {
    const { data, error } = await this.sb.rpc('join_with_code', { p_code: normalizeCode(code) })
    if (error) throw new Error(translateDbError(error))
    // A wrong code returns null instead of raising, so the failed attempt stays recorded for rate limiting.
    if (!data) throw new Error('Kode tidak valid atau sudah kedaluwarsa.')
    return data as string
  }

  async createInvitation(orgId: string, role: 'admin' | 'staff', label: string | null, access?: InvitationAccess): Promise<CreatedInvitation> {
    // only a staff code carries them (the database refuses them on an admin code)
    const staff = role === 'staff'
    const { data, error } = await this.sb.rpc('create_invitation_for_kos', {
      p_org_id: orgId,
      p_role: role,
      p_label: label?.trim() || null,
      p_input_only: staff && access?.inputOnly === true,
      p_can_correct: staff && access?.canCorrect === true,
      p_property_id: staff ? (access?.propertyId ?? null) : null,
    })
    // PGRST202: no such function yet (the app went out before schema.sql was re-run on the project); nothing was made
    if (error?.code === 'PGRST202') throw new Error(REDATE_NOT_DEPLOYED_MESSAGE)
    if (error) throw new Error(translateDbError(error))
    const row = (Array.isArray(data) ? data[0] : data) as { code: string; expires_at: string }
    return { code: formatCode(normalizeCode(row.code)), expiresAt: row.expires_at }
  }

  async setMemberRole(orgId: string, userId: string, role: MemberRole): Promise<void> {
    const { error } = await this.sb.rpc('set_member_role', { p_org_id: orgId, p_user_id: userId, p_role: role })
    if (error) throw new Error(translateDbError(error))
  }

  async setMemberInputOnly(orgId: string, userId: string, inputOnly: boolean): Promise<void> {
    const { error } = await this.sb.rpc('set_member_input_only', { p_org_id: orgId, p_user_id: userId, p_input_only: inputOnly })
    if (error) throw new Error(translateDbError(error))
  }

  async setMemberCanCorrect(orgId: string, userId: string, value: boolean): Promise<void> {
    const { error } = await this.sb.rpc('set_member_can_correct', { p_org_id: orgId, p_user_id: userId, p_can_correct: value })
    if (error) throw new Error(translateDbError(error))
  }

  async setMemberProperty(orgId: string, userId: string, propertyId: string | null): Promise<void> {
    const { error } = await this.sb.rpc('set_member_property', { p_org_id: orgId, p_user_id: userId, p_property_id: propertyId })
    // the app went out before schema.sql was re-run on the project; nothing changed
    if (error?.code === 'PGRST202') throw new Error(REDATE_NOT_DEPLOYED_MESSAGE)
    if (error) throw new Error(translateDbError(error))
  }

  async uploadFile(bucket: StorageBucket, path: string, file: Blob, contentType?: string): Promise<string | null> {
    // a proof photo is never overwritten; "already there" means this very upload arrived before (SPEC 7.36)
    const proof = isProofFile(bucket, path)
    const { error } = await this.sb.storage.from(bucket).upload(path, file, { upsert: !isNewOnlyFile(bucket, path), contentType })
    if (error && !(proof && isAlreadyStored(error.message))) throw new Error(translateDbError(error))
    return path
  }

  async getFileUrl(bucket: StorageBucket, path: string | null | undefined): Promise<string | null> {
    if (!path) return null
    const { data, error } = await this.sb.storage.from(bucket).createSignedUrl(path, 300)
    if (error) return null
    return data?.signedUrl ?? null
  }

  async removeFile(bucket: StorageBucket, path: string): Promise<void> {
    const { error } = await this.sb.storage.from(bucket).remove([path])
    if (error) throw new Error(translateDbError(error))
  }

  async removeMember(orgId: string, userId: string): Promise<void> {
    const { error } = await this.sb.rpc('remove_member', { p_org_id: orgId, p_user_id: userId })
    if (error) throw new Error(translateDbError(error))
  }

  /** One transaction in the database (redate_lease, security invoker: row-level security still applies). */
  async redateLease(input: RedateLeaseInput): Promise<void> {
    const { error } = await this.sb.rpc('redate_lease', {
      p_lease_id: input.leaseId,
      p_expected_start: input.expectedStart,
      p_new_start: input.newStart,
      p_new_end: input.newEnd,
      p_invoices: input.invoices.map((i) => ({ id: i.id, period_start: i.period_start, period_end: i.period_end, due_date: i.due_date })),
      p_note: input.note,
    })
    // SQLSTATE WB002: the lease or its invoices changed since the screen read them; nothing was written
    if (error?.code === 'WB002') throw new StaleWriteError(error.message)
    // PGRST202: no such function yet (the app went out before schema.sql was re-run on the project); nothing was written
    if (error?.code === 'PGRST202') throw new Error(REDATE_NOT_DEPLOYED_MESSAGE)
    if (error) throw new Error(translateDbError(error))
  }

  async reviseCheckout(leaseId: string, expectedCheckout: string, newCheckout: string): Promise<void> {
    const { error } = await this.sb.rpc('revise_checkout', { p_lease_id: leaseId, p_expected_checkout: expectedCheckout, p_new_checkout: newCheckout })
    // SQLSTATE WB002: the check-out day changed since the screen read it; nothing was written
    if (error?.code === 'WB002') throw new StaleWriteError(error.message)
    // PGRST202: no such function yet (the app went out before schema.sql was re-run on the project); nothing was written
    if (error?.code === 'PGRST202') throw new Error(REDATE_NOT_DEPLOYED_MESSAGE)
    if (error) throw new Error(translateDbError(error))
  }

  async cancelMistakenCheckin(leaseId: string, expectedStart: string): Promise<CancelCheckinResult> {
    const { data, error } = await this.sb.rpc('cancel_mistaken_checkin', { p_lease_id: leaseId, p_expected_start: expectedStart })
    // SQLSTATE WB002: the check-in day changed since the screen read it; nothing was written
    if (error?.code === 'WB002') throw new StaleWriteError(error.message)
    // PGRST202: no such function yet (the app went out before schema.sql was re-run on the project); nothing was written
    if (error?.code === 'PGRST202') throw new Error(REDATE_NOT_DEPLOYED_MESSAGE)
    if (error) throw new Error(translateDbError(error))
    const result = (data ?? {}) as Partial<CancelCheckinResult>
    return { payments_kept: Number(result.payments_kept ?? 0), amount_kept: Number(result.amount_kept ?? 0), invoices_voided: Number(result.invoices_voided ?? 0) }
  }
}
